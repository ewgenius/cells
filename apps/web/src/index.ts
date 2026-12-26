const OG_META_SELECTOR =
	'meta[property="og:image"], meta[name="twitter:image"]';

export default {
	async fetch(request, env) {
		const url = new URL(request.url);
		if (request.method === "GET" && url.pathname === "/health") {
			return new Response("ok");
		}

		const response = await env.ASSETS.fetch(request);
		const contentType = response.headers.get("content-type") ?? "";
		if (!contentType.includes("text/html")) {
			return response;
		}

		return new HTMLRewriter()
			.on(OG_META_SELECTOR, {
				element(el) {
					const content = el.getAttribute("content");
					if (content && content.startsWith("/")) {
						el.setAttribute("content", `${url.origin}${content}`);
					}
				},
			})
			.transform(response);
	},
} satisfies ExportedHandler<Env>;
