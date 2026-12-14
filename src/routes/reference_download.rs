use crate::error::{ApiError, ApiResult};
use reqwest::{header, RequestBuilder, StatusCode, Url};
use std::{future::Future, path::Path, time::Duration};
use tokio::{fs::OpenOptions, io::AsyncWriteExt};

pub(super) struct TransportGuard(pub tokio::task::JoinHandle<()>);
impl Drop for TransportGuard {
    fn drop(&mut self) {
        self.0.abort();
    }
}
pub(super) struct Prepared {
    pub builder: RequestBuilder,
    pub guard: Option<TransportGuard>,
}
impl From<RequestBuilder> for Prepared {
    fn from(builder: RequestBuilder) -> Self {
        Self {
            builder,
            guard: None,
        }
    }
}

#[derive(Clone, Copy)]
pub(super) struct Progress {
    pub downloaded: u64,
    pub total: Option<u64>,
    pub reconnecting: bool,
}

#[derive(Clone, Copy)]
struct Policy {
    attempts: usize,
    connect: Duration,
    idle: Duration,
    budget: Duration,
    backoff: Duration,
}
const POLICY: Policy = Policy {
    attempts: 4,
    connect: Duration::from_secs(30),
    idle: Duration::from_secs(45),
    budget: Duration::from_secs(360),
    backoff: Duration::from_secs(1),
};

#[derive(Default)]
struct Partial {
    bytes: u64,
    total: Option<u64>,
    etag: Option<header::HeaderValue>,
    resource: Option<Url>,
}
impl Partial {
    fn progress(&self, reconnecting: bool) -> Progress {
        Progress {
            downloaded: self.bytes,
            total: self.total,
            reconnecting,
        }
    }
}
enum Attempt {
    Complete,
    Retry(&'static str, Duration),
}
fn retry(reason: &'static str) -> Attempt {
    Attempt::Retry(reason, Duration::ZERO)
}
fn io_error(_: std::io::Error) -> ApiError {
    ApiError::bad("原片临时文件写入失败，请稍后重试")
}
fn range(value: &str) -> Option<(u64, u64, u64)> {
    let (bounds, total) = value.strip_prefix("bytes ")?.split_once('/')?;
    let (start, end) = bounds.split_once('-')?;
    let (start, end, total) = (start.parse().ok()?, end.parse().ok()?, total.parse().ok()?);
    (start <= end && end < total).then_some((start, end, total))
}
fn strong_etag(headers: &header::HeaderMap) -> Option<header::HeaderValue> {
    let value = headers.get(header::ETAG)?;
    let text = value.to_str().ok()?;
    (text.len() >= 2 && text.len() <= 1024 && text.starts_with('"') && text.ends_with('"'))
        .then(|| value.clone())
}

// The request factory is injected for local transport tests. Production always
// supplies reference_egress::request: each attempt and redirect repeats its
// public-address/DNS pinning checks; transport credentials stay in the proxy.
pub(super) async fn download<R, RF, P, PF, B>(
    raw: &str,
    path: &Path,
    max: u64,
    request: R,
    progress: P,
) -> ApiResult<()>
where
    R: FnMut(Url) -> RF,
    RF: Future<Output = ApiResult<B>>,
    B: Into<Prepared>,
    P: FnMut(Progress) -> PF,
    PF: Future<Output = ApiResult<()>>,
{
    bounded(raw, path, max, POLICY, request, progress).await
}

async fn bounded<R, RF, P, PF, B>(
    raw: &str,
    path: &Path,
    max: u64,
    policy: Policy,
    mut request: R,
    mut progress: P,
) -> ApiResult<()>
where
    R: FnMut(Url) -> RF,
    RF: Future<Output = ApiResult<B>>,
    B: Into<Prepared>,
    P: FnMut(Progress) -> PF,
    PF: Future<Output = ApiResult<()>>,
{
    let initial = Url::parse(raw).map_err(|_| ApiError::bad("视频链接无效"))?;
    tokio::time::timeout(policy.budget, async {
        let mut partial = Partial::default();
        let mut reason = "原片未下载完整";
        let mut delay = Duration::ZERO;
        for index in 0..policy.attempts {
            if index > 0 {
                progress(partial.progress(true)).await?;
                tokio::time::sleep(delay.max(policy.backoff * (1 << (index - 1)))).await;
            }
            match attempt(
                &initial,
                path,
                max,
                policy,
                &mut partial,
                &mut request,
                &mut progress,
            )
            .await?
            {
                Attempt::Complete => return Ok(()),
                Attempt::Retry(message, wait) => {
                    reason = message;
                    delay = wait;
                    // Deliberately exclude URLs, headers and reqwest's error text.
                    tracing::warn!(
                        attempt = index + 1,
                        downloaded = partial.bytes,
                        reason,
                        "reference source transfer interrupted"
                    );
                    progress(partial.progress(true)).await?;
                }
            }
        }
        Err(ApiError::bad(format!(
            "{reason}，已自动重试 {} 次，请稍后重试或更换原片",
            policy.attempts - 1
        )))
    })
    .await
    .map_err(|_| ApiError::bad("原片下载超过 6 分钟，任务已停止，请重试或上传原片"))?
}

async fn attempt<R, RF, P, PF, B>(
    initial: &Url,
    path: &Path,
    max: u64,
    policy: Policy,
    partial: &mut Partial,
    request: &mut R,
    progress: &mut P,
) -> ApiResult<Attempt>
where
    R: FnMut(Url) -> RF,
    RF: Future<Output = ApiResult<B>>,
    B: Into<Prepared>,
    P: FnMut(Progress) -> PF,
    PF: Future<Output = ApiResult<()>>,
{
    let mut url = initial.clone();
    for _ in 0..5 {
        let resume =
            partial.bytes > 0 && partial.etag.is_some() && partial.resource.as_ref() == Some(&url);
        let response = tokio::time::timeout(policy.connect, async {
            let Prepared { builder, guard } = request(url.clone()).await?.into();
            let mut builder = builder.header(header::ACCEPT_ENCODING, "identity");
            if resume {
                builder = builder
                    .header(header::RANGE, format!("bytes={}-", partial.bytes))
                    .header(header::IF_RANGE, partial.etag.clone().unwrap());
            }
            // Keep policy errors separate from retryable transport failures.
            Ok::<_, ApiError>((builder.send().await, guard))
        })
        .await;
        let (mut response, _transport_guard) = match response {
            Err(_) => return Ok(retry("连接原片来源超时")),
            Ok(result) => match result? {
                (Err(_), _) => return Ok(retry("连接原片来源失败")),
                (Ok(response), guard) => (response, guard),
            },
        };
        let status = response.status();
        if matches!(status.as_u16(), 301 | 302 | 303 | 307 | 308) {
            url = response
                .headers()
                .get(header::LOCATION)
                .and_then(|v| v.to_str().ok())
                .and_then(|v| url.join(v).ok())
                .ok_or_else(|| ApiError::bad("视频来源跳转无效"))?;
            continue;
        }
        if matches!(status.as_u16(), 408 | 429 | 500 | 502 | 503 | 504) {
            let wait = response
                .headers()
                .get(header::RETRY_AFTER)
                .map(|value| {
                    let raw = value.to_str().unwrap_or_default();
                    raw.parse::<u64>()
                        .ok()
                        .or_else(|| {
                            chrono::DateTime::parse_from_rfc2822(raw).ok().map(|at| {
                                (at.timestamp() - chrono::Utc::now().timestamp()).max(0) as u64
                            })
                        })
                        .unwrap_or(31)
                })
                .unwrap_or(0);
            if wait > 30 {
                return Err(ApiError::bad(format!(
                    "原片来源暂不可用（HTTP {}），请稍后重试",
                    status.as_u16()
                )));
            }
            return Ok(Attempt::Retry(
                "原片来源暂时不可用",
                Duration::from_secs(wait),
            ));
        }
        if status == StatusCode::RANGE_NOT_SATISFIABLE && resume {
            *partial = Partial::default();
            return Ok(retry("原片来源不再支持续传，重新获取原片"));
        }
        if !matches!(status, StatusCode::OK | StatusCode::PARTIAL_CONTENT) {
            return Err(ApiError::bad(format!(
                "视频来源返回 HTTP {}，请重试或更新有权访问的原片",
                status.as_u16()
            )));
        }
        if response
            .headers()
            .get(header::CONTENT_ENCODING)
            .is_some_and(|v| v != "identity")
        {
            return Err(ApiError::bad(
                "视频来源返回的编码不支持安全下载，请更换原片链接",
            ));
        }
        let length = response.content_length();
        let validator = strong_etag(response.headers());
        let (offset, expected_end, total) = if status == StatusCode::PARTIAL_CONTENT {
            let (start, end, total) = response
                .headers()
                .get(header::CONTENT_RANGE)
                .and_then(|v| v.to_str().ok())
                .and_then(range)
                .ok_or_else(|| ApiError::bad("视频来源返回了无效的分段数据，请更换原片链接"))?;
            if total > max {
                return Err(ApiError::bad("原片超过 100 MiB"));
            }
            if length.is_some_and(|n| n != end - start + 1) {
                return Err(ApiError::bad("视频来源分段长度不一致，请更换原片链接"));
            }
            if (resume
                && (start != partial.bytes
                    || validator != partial.etag
                    || partial.total.is_some_and(|n| n != total)))
                || (!resume && start != 0)
            {
                *partial = Partial::default();
                return Ok(retry("原片分段信息已变化，重新获取原片"));
            }
            (start, Some(end + 1), Some(total))
        } else {
            // A server may ignore Range or change the representation: overwrite,
            // never append a 200 response to an incomplete old file.
            (0, length, length)
        };
        if total.is_some_and(|n| n > max) {
            return Err(ApiError::bad("原片超过 100 MiB"));
        }
        partial.bytes = offset;
        partial.total = total;
        partial.etag = validator;
        partial.resource = Some(url.clone());
        let mut file = OpenOptions::new()
            .create(true)
            .write(true)
            .append(offset > 0)
            .truncate(offset == 0)
            .open(path)
            .await
            .map_err(io_error)?;
        progress(partial.progress(false)).await?;
        let mut reported = tokio::time::Instant::now();
        loop {
            let chunk = match tokio::time::timeout(policy.idle, response.chunk()).await {
                Err(_) => {
                    file.flush().await.map_err(io_error)?;
                    return Ok(retry("下载原片长时间无新数据"));
                }
                Ok(Err(_)) => {
                    file.flush().await.map_err(io_error)?;
                    return Ok(retry("下载原片连接中断"));
                }
                Ok(Ok(None)) => break,
                Ok(Ok(Some(chunk))) => chunk,
            };
            let bytes = partial
                .bytes
                .checked_add(chunk.len() as u64)
                .filter(|n| *n <= max)
                .ok_or_else(|| ApiError::bad("原片超过 100 MiB"))?;
            if expected_end.is_some_and(|end| bytes > end) {
                return Err(ApiError::bad("视频来源返回了超出声明长度的数据"));
            }
            file.write_all(&chunk).await.map_err(io_error)?;
            partial.bytes = bytes;
            if reported.elapsed() >= Duration::from_secs(1) {
                progress(partial.progress(false)).await?;
                reported = tokio::time::Instant::now();
            }
        }
        file.flush().await.map_err(io_error)?;
        if partial.bytes == 0
            || expected_end.is_some_and(|n| n != partial.bytes)
            || total.is_some_and(|n| n != partial.bytes)
        {
            return Ok(retry("原片未下载完整"));
        }
        progress(partial.progress(false)).await?;
        return Ok(Attempt::Complete);
    }
    Err(ApiError::bad("视频来源跳转次数过多"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{Arc, Mutex};
    use tokio::{
        io::{AsyncReadExt, AsyncWriteExt},
        net::TcpListener,
    };

    fn policy() -> Policy {
        Policy {
            attempts: 4,
            connect: Duration::from_secs(1),
            idle: Duration::from_millis(500),
            budget: Duration::from_secs(4),
            backoff: Duration::ZERO,
        }
    }
    fn full(body: &str, tag: &str) -> String {
        format!("HTTP/1.1 200 OK\r\nContent-Length: {}\r\nETag: {tag}\r\nConnection: close\r\n\r\n{body}", body.len())
    }
    fn broken(tag: &str) -> String {
        format!("HTTP/1.1 200 OK\r\nContent-Length: 10\r\nETag: {tag}\r\nConnection: close\r\n\r\nabcde")
    }
    async fn server(
        responses: Vec<String>,
        stall: Duration,
    ) -> (String, tokio::task::JoinHandle<Vec<String>>) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!(
            "http://{}/video?private=test-only",
            listener.local_addr().unwrap()
        );
        let task = tokio::spawn(async move {
            let mut requests = Vec::new();
            for response in responses {
                let response = if response.to_ascii_lowercase().contains("\r\nconnection:") {
                    response
                } else {
                    // This fixture closes every socket; advertise that rather
                    // than racing reqwest's keep-alive connection pool.
                    response.replacen("\r\n\r\n", "\r\nConnection: close\r\n\r\n", 1)
                };
                let (mut stream, _) = listener.accept().await.unwrap();
                let mut bytes = Vec::new();
                while !bytes.ends_with(b"\r\n\r\n") {
                    let mut part = [0u8; 1024];
                    let size = stream.read(&mut part).await.unwrap();
                    assert!(size > 0 && bytes.len() < 8192);
                    bytes.extend_from_slice(&part[..size]);
                }
                requests.push(String::from_utf8(bytes).unwrap().to_ascii_lowercase());
                stream.write_all(response.as_bytes()).await.unwrap();
                stream.flush().await.unwrap();
                tokio::time::sleep(stall).await;
                let _ = stream.shutdown().await;
            }
            requests
        });
        (url, task)
    }
    struct File(std::path::PathBuf);
    impl File {
        fn new() -> Self {
            Self(
                std::env::temp_dir()
                    .join(format!("reference-download-test-{}", uuid::Uuid::new_v4())),
            )
        }
    }
    impl Drop for File {
        fn drop(&mut self) {
            let _ = std::fs::remove_file(&self.0);
        }
    }
    async fn exercise(
        responses: Vec<String>,
        expected: Option<&str>,
    ) -> (Vec<String>, Vec<Progress>, ApiResult<()>) {
        let (url, task) = server(responses, Duration::from_millis(15)).await;
        let path = File::new();
        let client = reqwest::Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .unwrap();
        let updates = Arc::new(Mutex::new(Vec::new()));
        let result = bounded(
            &url,
            &path.0,
            20,
            policy(),
            |url| std::future::ready(Ok(client.get(url))),
            |p| {
                updates.lock().unwrap().push(p);
                std::future::ready(Ok(()))
            },
        )
        .await;
        if let Some(expected) = expected {
            assert!(result.is_ok(), "{:?}", result);
            assert_eq!(tokio::fs::read(&path.0).await.unwrap(), expected.as_bytes());
        }
        let requests = tokio::time::timeout(Duration::from_secs(1), task)
            .await
            .unwrap()
            .unwrap();
        let updates = updates.lock().unwrap().clone();
        (requests, updates, result)
    }

    #[tokio::test]
    async fn resumes_only_matching_range_and_strong_validator() {
        let (requests, updates, _) = exercise(vec![broken("\"v1\""),
            "HTTP/1.1 206 Partial Content\r\nContent-Length: 5\r\nContent-Range: bytes 5-9/10\r\nETag: \"v1\"\r\n\r\nfghij".into()], Some("abcdefghij")).await;
        assert!(requests[1].contains("range: bytes=5-"));
        assert!(requests[1].contains("if-range: \"v1\""));
        assert!(updates.iter().any(|p| p.reconnecting && p.downloaded == 5));
        assert_eq!(updates.last().unwrap().downloaded, 10);
        assert!(!requests.iter().any(|r| r.contains("authorization:")));
    }

    #[tokio::test]
    async fn ignored_range_replaces_partial_file() {
        let (requests, _, _) = exercise(
            vec![broken("\"old\""), full("NEW-CONTENT", "\"new\"")],
            Some("NEW-CONTENT"),
        )
        .await;
        assert!(requests[1].contains("range: bytes=5-"));
    }

    #[tokio::test]
    async fn truncated_chunked_body_can_resume_with_verified_etag() {
        exercise(vec!["HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\nETag: \"v1\"\r\nConnection: close\r\n\r\n5\r\nabcde\r\n".into(),
            "HTTP/1.1 206 Partial Content\r\nContent-Length: 5\r\nContent-Range: bytes 5-9/10\r\nETag: \"v1\"\r\n\r\nfghij".into()], Some("abcdefghij")).await;
    }

    #[tokio::test]
    async fn weak_validator_restarts_without_range() {
        let (requests, _, _) = exercise(
            vec![broken("W/\"v1\""), full("abcdefghij", "W/\"v1\"")],
            Some("abcdefghij"),
        )
        .await;
        assert!(!requests[1].contains("range:"));
    }

    #[tokio::test]
    async fn changed_validator_or_wrong_offset_never_splices_files() {
        for (start, tag) in [(5, "\"new\""), (4, "\"old\"")] {
            let end = start + 4;
            let wire = format!("HTTP/1.1 206 Partial Content\r\nContent-Length: 5\r\nContent-Range: bytes {start}-{end}/10\r\nETag: {tag}\r\n\r\nfghij");
            let (requests, _, _) = exercise(
                vec![broken("\"old\""), wire, full("NEW-CONTENT", "\"new\"")],
                Some("NEW-CONTENT"),
            )
            .await;
            assert!(!requests[2].contains("range:"));
        }
    }

    #[tokio::test]
    async fn redirect_to_new_resource_does_not_forward_partial_validator() {
        let (requests, _, _) = exercise(
            vec![
                broken("\"old\""),
                "HTTP/1.1 302 Found\r\nLocation: /new\r\nContent-Length: 0\r\n\r\n".into(),
                full("NEW-CONTENT", "\"new\""),
            ],
            Some("NEW-CONTENT"),
        )
        .await;
        assert!(
            requests[2].starts_with("get /new "),
            "{}",
            requests[2].lines().next().unwrap()
        );
        assert!(!requests[2].contains("range:"));
    }

    #[tokio::test]
    async fn transient_status_retries_but_access_denial_does_not() {
        let (requests, _, _) = exercise(
            vec![
                "HTTP/1.1 503 Unavailable\r\nRetry-After: 0\r\nContent-Length: 0\r\n\r\n".into(),
                full("abcdefghij", "\"v1\""),
            ],
            Some("abcdefghij"),
        )
        .await;
        assert_eq!(requests.len(), 2);
        let (requests, _, result) = exercise(
            vec!["HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n".into()],
            None,
        )
        .await;
        assert_eq!(requests.len(), 1);
        let error = result.unwrap_err();
        assert!(error.msg.contains("403"));
        assert!(!error.msg.contains("private") && !error.msg.contains("127.0.0.1"));
    }

    #[tokio::test]
    async fn repeated_truncation_is_bounded_and_not_successful() {
        let (requests, _, result) = exercise(vec![broken("W/\"v1\""); 4], None).await;
        assert_eq!(requests.len(), 4);
        assert!(result.unwrap_err().msg.contains("3 次"));
    }

    #[tokio::test]
    async fn oversized_partial_response_is_rejected() {
        let (_, _, result) = exercise(vec!["HTTP/1.1 206 Partial Content\r\nContent-Length: 5\r\nContent-Range: bytes 0-4/100\r\n\r\nabcde".into()], None).await;
        assert!(result.unwrap_err().msg.contains("100 MiB"));
    }

    #[tokio::test]
    async fn redirect_rechecks_request_policy() {
        let (url, task) = server(
            vec!["HTTP/1.1 302 Found\r\nLocation: /blocked\r\nContent-Length: 0\r\n\r\n".into()],
            Duration::ZERO,
        )
        .await;
        let path = File::new();
        let client = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .no_proxy()
            .build()
            .unwrap();
        let result = bounded(
            &url,
            &path.0,
            20,
            policy(),
            |url| {
                std::future::ready(if url.path() == "/blocked" {
                    Err(ApiError::bad("blocked by address policy"))
                } else {
                    Ok(client.get(url))
                })
            },
            |_| std::future::ready(Ok(())),
        )
        .await;
        assert_eq!(result.unwrap_err().msg, "blocked by address policy");
        assert_eq!(task.await.unwrap().len(), 1);
    }

    #[tokio::test]
    async fn idle_timeout_reconnects_with_preserved_bytes() {
        let (url, task) = server(vec![broken("\"v1\""),
            "HTTP/1.1 206 Partial Content\r\nContent-Length: 5\r\nContent-Range: bytes 5-9/10\r\nETag: \"v1\"\r\n\r\nfghij".into()], Duration::from_millis(150)).await;
        let path = File::new();
        let client = reqwest::Client::builder().no_proxy().build().unwrap();
        let mut limits = policy();
        limits.idle = Duration::from_millis(50);
        bounded(
            &url,
            &path.0,
            20,
            limits,
            |url| std::future::ready(Ok(client.get(url))),
            |_| std::future::ready(Ok(())),
        )
        .await
        .unwrap();
        assert_eq!(tokio::fs::read(&path.0).await.unwrap(), b"abcdefghij");
        assert!(task.await.unwrap()[1].contains("range: bytes=5-"));
    }
}
