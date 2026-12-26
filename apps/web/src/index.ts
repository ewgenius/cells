export default {
	fetch(request) {
		const url = new URL(request.url);
		if (request.method === "GET" && url.pathname === "/health") {
			return new Response("ok");
		}
		return new Response("Not Found", { status: 404 });
	},
} satisfies ExportedHandler;
