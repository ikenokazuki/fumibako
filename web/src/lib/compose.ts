/** Addresses that open a message which is already written, with nobody in it if `to` is empty. A key in the link goes to that mail service, never to this server. */
export function composeUrls(to: string, subject: string, body: string) {
  // Not URLSearchParams: it writes a space as "+", which mail programs show as it is.
  const query = (fields: Record<string, string>) => Object.entries(fields).filter(([, v]) => v).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join("&");
  return {
    app: `mailto:${encodeURIComponent(to)}?${query({ subject, body })}`,
    gmail: `https://mail.google.com/mail/?${query({ view: "cm", fs: "1", to, su: subject, body })}`,
    outlook: `https://outlook.office.com/mail/deeplink/compose?${query({ to, subject, body })}`,
  };
}
