/**
 * Behind Traefik over HTTPS, tell browsers to keep using HTTPS for a year.
 * Subdomains are left out: other apps on the same domain may still serve
 * plain HTTP. Plain HTTP requests get nothing, as the standard says.
 */
export const hstsHeader = (proto: string | string[] | undefined) => {
	const first = (Array.isArray(proto) ? proto[0] : proto)
		?.split(",")[0]
		?.trim()
		.toLowerCase();
	return first === "https" ? "max-age=31536000" : null;
};
