//! Proxy transport with public destination addresses pinned before CONNECT.
//! The short-lived local tunnel never receives plaintext origin requests:
//! reqwest performs the original HTTPS handshake and certificate verification.
use super::{
    business_proxy,
    reference_download::{Prepared, TransportGuard},
    studio,
};
use crate::{
    error::{ApiError, ApiResult},
    AppState,
};
use axum::http::{header::HeaderValue, uri::Authority, Uri};
use base64::{engine::general_purpose::STANDARD, Engine};
use hyper_util::{client::legacy::connect::proxy::Tunnel, rt::TokioIo};
use reqwest::Url;
use std::{net::SocketAddr, time::Duration};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
};
use tower_service::Service;

fn transport_error() -> ApiError {
    ApiError::bad("无法通过已配置的出口连接原片，请检查代理连接")
}

fn proxy_parts(mut proxy: Url) -> ApiResult<(Uri, Option<HeaderValue>)> {
    let auth = if !proxy.username().is_empty() || proxy.password().is_some() {
        let username = percent_encoding::percent_decode_str(proxy.username()).collect::<Vec<_>>();
        let password = percent_encoding::percent_decode_str(proxy.password().unwrap_or_default())
            .collect::<Vec<_>>();
        let mut pair = username;
        pair.push(b':');
        pair.extend(password);
        Some(
            HeaderValue::from_str(&format!("Basic {}", STANDARD.encode(pair)))
                .map_err(|_| transport_error())?,
        )
    } else {
        None
    };
    proxy.set_username("").map_err(|_| transport_error())?;
    proxy.set_password(None).map_err(|_| transport_error())?;
    Ok((proxy.as_str().parse().map_err(|_| transport_error())?, auth))
}

async fn request_head(stream: &mut TcpStream) -> Result<String, ()> {
    let mut bytes = Vec::with_capacity(512);
    while !bytes.ends_with(b"\r\n\r\n") {
        if bytes.len() >= 8192 {
            return Err(());
        }
        let mut byte = [0];
        stream.read_exact(&mut byte).await.map_err(|_| ())?;
        bytes.push(byte[0]);
    }
    String::from_utf8(bytes).map_err(|_| ())
}

fn valid_connect(head: &str, host: &str) -> bool {
    let mut words = head.lines().next().unwrap_or_default().split_whitespace();
    if words.next() != Some("CONNECT") {
        return false;
    }
    let Some(authority) = words.next().and_then(|s| s.parse::<Authority>().ok()) else {
        return false;
    };
    authority
        .host()
        .trim_matches(['[', ']'])
        .eq_ignore_ascii_case(host.trim_matches(['[', ']']))
        && authority.port_u16() == Some(443)
        && matches!(words.next(), Some("HTTP/1.0" | "HTTP/1.1"))
        && words.next().is_none()
}

async fn bridge(
    listener: TcpListener,
    host: String,
    target: SocketAddr,
    proxy: Uri,
    auth: Option<HeaderValue>,
) {
    let setup = tokio::time::timeout(Duration::from_secs(30), async {
        let (mut local, _) = listener.accept().await.map_err(|_| ())?;
        if !valid_connect(&request_head(&mut local).await?, &host) {
            return Err(());
        }
        let connector = hyper_rustls::HttpsConnectorBuilder::new()
            .with_webpki_roots()
            .https_or_http()
            .enable_http1()
            .build();
        let mut tunnel = Tunnel::new(proxy, connector);
        if let Some(auth) = auth {
            tunnel = tunnel.with_auth(auth);
        }
        // Use the checked numeric address, not the proxy's DNS. The inner TLS
        // session still validates the original hostname inside reqwest.
        let destination: Uri = format!("https://{target}").parse().map_err(|_| ())?;
        let remote = tunnel.call(destination).await.map_err(|_| ())?;
        local
            .write_all(b"HTTP/1.1 200 Connection established\r\n\r\n")
            .await
            .map_err(|_| ())?;
        Ok::<_, ()>((local, TokioIo::new(remote)))
    })
    .await;
    if let Ok(Ok((mut local, mut remote))) = setup {
        let _ = tokio::io::copy_bidirectional(&mut local, &mut remote).await;
    } else {
        tracing::warn!("reference proxy tunnel setup failed");
    }
}

pub(super) async fn request(s: &AppState, url: Url) -> ApiResult<Prepared> {
    let mut addresses = studio::public_media_addresses(&url).await?;
    addresses.sort_by_key(|a| a.is_ipv6());
    let host = url.host_str().unwrap().to_owned();
    let configured = business_proxy::reference_proxy_url(s).await?;
    let mut client = reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .resolve_to_addrs(&host, &addresses)
        .connect_timeout(Duration::from_secs(10));
    let guard = if configured.trim().is_empty() {
        None
    } else {
        let proxy = business_proxy::proxy_url(configured.trim())?;
        let (proxy, auth) = proxy_parts(proxy)?;
        let listener = TcpListener::bind("127.0.0.1:0")
            .await
            .map_err(|_| transport_error())?;
        let local = listener.local_addr().map_err(|_| transport_error())?;
        let guard = TransportGuard(tokio::spawn(bridge(
            listener,
            host,
            addresses[0],
            proxy,
            auth,
        )));
        client = client.proxy(
            reqwest::Proxy::https(format!("http://{local}")).map_err(|_| transport_error())?,
        );
        Some(guard)
    };
    Ok(Prepared {
        builder: client.build().map_err(|_| transport_error())?.get(url),
        guard,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn connect_is_restricted_to_the_validated_authority() {
        assert!(valid_connect(
            "CONNECT media.example:443 HTTP/1.1\r\n\r\n",
            "media.example"
        ));
        for line in [
            "CONNECT 127.0.0.1:443 HTTP/1.1",
            "CONNECT media.example:80 HTTP/1.1",
            "GET https://media.example/ HTTP/1.1",
            "CONNECT media.example:443 HTTP/1.1 extra",
        ] {
            assert!(!valid_connect(line, "media.example"));
        }
    }

    #[tokio::test]
    async fn proxy_sees_pinned_ip_and_only_its_own_credentials() {
        let upstream = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let proxy = Url::parse(&format!(
            "http://test-user:p%40ss@{}",
            upstream.local_addr().unwrap()
        ))
        .unwrap();
        let (proxy, auth) = proxy_parts(proxy).unwrap();
        assert!(!proxy.to_string().contains("test-user"));
        let server = tokio::spawn(async move {
            let (mut socket, _) = upstream.accept().await.unwrap();
            let head = request_head(&mut socket).await.unwrap();
            assert!(head.starts_with("CONNECT 8.8.8.8:443 HTTP/1.1"));
            assert!(head.to_ascii_lowercase().contains(&format!(
                "proxy-authorization: basic {}",
                STANDARD.encode("test-user:p@ss").to_ascii_lowercase()
            )));
            assert!(!head.contains("media.example") && !head.contains("private-token"));
            socket
                .write_all(b"HTTP/1.1 200 Connection established\r\n\r\n")
                .await
                .unwrap();
            let mut payload = [0; 4];
            socket.read_exact(&mut payload).await.unwrap();
            socket.write_all(&payload).await.unwrap();
        });
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let guard = TransportGuard(tokio::spawn(bridge(
            listener,
            "media.example".into(),
            "8.8.8.8:443".parse().unwrap(),
            proxy,
            auth,
        )));
        let mut client = TcpStream::connect(address).await.unwrap();
        client
            .write_all(b"CONNECT media.example:443 HTTP/1.1\r\nHost: media.example:443\r\n\r\n")
            .await
            .unwrap();
        assert!(request_head(&mut client)
            .await
            .unwrap()
            .starts_with("HTTP/1.1 200"));
        client.write_all(b"ping").await.unwrap();
        let mut result = [0; 4];
        client.read_exact(&mut result).await.unwrap();
        assert_eq!(&result, b"ping");
        server.await.unwrap();
        drop(guard);
    }

    #[tokio::test]
    async fn rejected_authority_never_reaches_the_proxy() {
        let upstream = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let local = listener.local_addr().unwrap();
        let guard = TransportGuard(tokio::spawn(bridge(
            listener,
            "media.example".into(),
            "8.8.8.8:443".parse().unwrap(),
            format!("http://{}", upstream.local_addr().unwrap())
                .parse()
                .unwrap(),
            None,
        )));
        let mut client = TcpStream::connect(local).await.unwrap();
        client
            .write_all(b"CONNECT 127.0.0.1:443 HTTP/1.1\r\n\r\n")
            .await
            .unwrap();
        assert!(
            tokio::time::timeout(Duration::from_millis(100), upstream.accept())
                .await
                .is_err()
        );
        drop(guard);
    }

    #[tokio::test]
    async fn dropping_request_guard_closes_the_listener() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let guard = TransportGuard(tokio::spawn(bridge(
            listener,
            "media.example".into(),
            "8.8.8.8:443".parse().unwrap(),
            "http://127.0.0.1:1".parse().unwrap(),
            None,
        )));
        drop(guard);
        tokio::task::yield_now().await;
        assert!(TcpStream::connect(address).await.is_err());
    }
}
