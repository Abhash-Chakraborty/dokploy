import { useEffect, useState } from "react";
import { CopyButton } from "~/components/assistant/message-parts";

const KEY_PLACEHOLDER = "<your API key>";

const Snippet = ({ label, text }: { label: string; text: string }) => (
	<div className="flex min-w-0 flex-col gap-1">
		<span className="text-xs text-muted-foreground">{label}</span>
		<div className="flex min-w-0 items-start justify-between gap-2 rounded-lg border border-border/60 bg-muted/40 py-1.5 pr-1 pl-3">
			<pre className="min-w-0 overflow-x-auto whitespace-pre font-mono text-[12px] leading-5">
				{text}
			</pre>
			<CopyButton text={text} label={`Copy ${label}`} className="shrink-0" />
		</div>
	</div>
);

/**
 * Setup lines for pointing a coding agent at this server's MCP endpoint. The
 * key stays a placeholder: its value is shown once, when it is created.
 */
export const ConnectAgent = () => {
	// The origin is only known in the browser; this page renders on the server too.
	const [origin, setOrigin] = useState("https://<your-panel>");
	useEffect(() => setOrigin(window.location.origin), []);
	const url = `${origin}/api/mcp`;
	const claude = `claude mcp add --transport http dokploy ${url} --header "x-api-key: ${KEY_PLACEHOLDER}"`;
	const json = JSON.stringify(
		{
			mcpServers: {
				dokploy: {
					type: "http",
					url,
					headers: { "x-api-key": KEY_PLACEHOLDER },
				},
			},
		},
		null,
		2,
	);

	return (
		<div className="flex flex-col gap-3 border-t border-border/70 pt-4">
			<div className="flex flex-col gap-0.5">
				<h4 className="text-sm font-medium">Connect a coding agent</h4>
				<p className="text-[13px] text-muted-foreground">
					Claude Code, Codex, Cursor or any MCP client can use a key from this
					list. The agent can do what you can, nothing more.
				</p>
			</div>
			<Snippet label="MCP URL" text={url} />
			<Snippet label="Claude Code" text={claude} />
			<Snippet label="Other MCP clients (JSON)" text={json} />
		</div>
	);
};
