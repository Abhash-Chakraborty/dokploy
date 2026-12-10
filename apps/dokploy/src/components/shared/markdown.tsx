import { lazy, Suspense } from "react";
import type { Options } from "react-markdown";

// react-markdown and its micromark/mdast stack add ~110 KB to whichever route imports them,
// while they only render AI replies and licence text that appear after user action.
const ReactMarkdown = lazy(() => import("react-markdown"));

export const Markdown = (props: Options) => (
	<Suspense
		fallback={
			<div
				className={props.className ?? undefined}
				style={{ whiteSpace: "pre-wrap" }}
			>
				{props.children}
			</div>
		}
	>
		<ReactMarkdown {...props} />
	</Suspense>
);
