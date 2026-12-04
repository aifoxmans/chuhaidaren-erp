/** Reserve the tab during the click, before an async URL request loses activation. */
export async function openAuthorization(getUrl: () => Promise<{ url: string }>) {
  const popup = window.open('about:blank', '_blank');
  if (popup) popup.opener = null;
  try {
    const { url } = await getUrl();
    if (!/^https:\/\//i.test(url)) throw new Error('授权链接无效，请重试');
    if (popup && !popup.closed) popup.location.href = url;
    return { url, opened: !!popup && !popup.closed };
  } catch (err) {
    popup?.close();
    throw err;
  }
}
