import { lazy, Suspense } from "react";
import { cn } from "~/lib/utils";
import type { CodeEditorProps } from "./code-editor-view";

// CodeMirror is ~160 KB gzipped and most pages only show an editor inside a dialog or tab,
// so it loads when an editor first renders rather than with every route that imports one.
const CodeEditorView = lazy(() => import("./code-editor-view"));

export const CodeEditor = (props: CodeEditorProps) => (
	<Suspense fallback={<CodeEditorPlaceholder {...props} />}>
		<CodeEditorView {...props} />
	</Suspense>
);

const CodeEditorPlaceholder = ({
	wrapperClassName,
	className,
	height,
	minHeight,
	maxHeight,
}: CodeEditorProps) => (
	<div className={cn("overflow-auto", wrapperClassName)}>
		<div
			aria-busy="true"
			className={cn(
				"w-full h-full text-sm leading-relaxed relative",
				className,
			)}
			style={{ height, minHeight, maxHeight }}
		/>
	</div>
);
