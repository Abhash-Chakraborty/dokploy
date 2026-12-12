import { AlertTriangle, RotateCcw } from "lucide-react";
import { Component, type ErrorInfo, type ReactNode } from "react";
import { Button } from "~/components/ui/button";
import { isStaleChunkError, reloadForStaleChunk } from "~/lib/stale-chunk";

interface Props {
	children: ReactNode;
	/** Shown in the fallback so the reader knows which part failed. */
	label?: string;
}

interface State {
	error: Error | null;
}

/**
 * Catches render errors from a dashboard route so one broken panel can't take
 * the whole shell down with it. The sidebar, breadcrumb and navigation stay
 * usable, and the reader gets the actual error plus a way to retry.
 */
export class RouteErrorBoundary extends Component<Props, State> {
	state: State = { error: null };

	static getDerivedStateFromError(error: Error): State {
		return { error };
	}

	componentDidCatch(error: Error, info: ErrorInfo) {
		console.error("Route render failed:", error, info.componentStack);
		if (isStaleChunkError(error)) reloadForStaleChunk();
	}

	private reset = () => {
		this.setState({ error: null });
	};

	render() {
		const { error } = this.state;
		if (!error) return this.props.children;

		const { label } = this.props;

		return (
			<div className="flex w-full max-w-2xl flex-col gap-4 py-6">
				<div className="flex items-start gap-3">
					<AlertTriangle className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
					<div className="flex flex-col gap-1">
						<h2 className="text-base font-semibold">
							{label
								? `${label} failed to render`
								: "This page failed to render"}
						</h2>
						<p className="text-[13px] text-muted-foreground">
							The rest of the dashboard still works. Retry re-renders just this
							section.
						</p>
					</div>
				</div>
				<pre className="max-h-40 w-full overflow-auto rounded-lg bg-muted p-3 text-left font-mono text-xs text-muted-foreground">
					{error.message || String(error)}
				</pre>
				<div className="flex flex-wrap gap-2">
					<Button variant="outline" onClick={this.reset}>
						<RotateCcw className="size-4" />
						Retry
					</Button>
					<Button variant="ghost" onClick={() => window.location.reload()}>
						Reload page
					</Button>
				</div>
			</div>
		);
	}
}
