/** Only same-site paths are followed after sign-in; "//host" and "/\host" would leave the site. */
export function safeCallbackUrl(value, fallback = "/dashboard") {
  return typeof value === "string" && /^\/(?![/\\])/.test(value) ? value : fallback;
}
