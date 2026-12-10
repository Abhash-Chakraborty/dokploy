import copy from "copy-to-clipboard";
import { Clipboard, Eye, EyeOff } from "lucide-react";
import { type ReactNode, useRef, useState } from "react";
import { toast } from "sonner";
import { cn } from "~/lib/utils";
import { Button } from "../ui/button";
import { Input, type InputProps } from "../ui/input";

export const ToggleVisibilityInput = ({ ...props }: InputProps) => {
	const inputRef = useRef<HTMLInputElement>(null);

	return (
		<div className="flex w-full items-center gap-2">
			<Input ref={inputRef} {...props} type="password" />
			<Button
				variant="ghost"
				size="icon"
				aria-label="Copy"
				onClick={() => {
					copy(inputRef.current?.value || "");
					toast.success("Copied to clipboard");
				}}
			>
				<Clipboard className="size-4 text-muted-foreground" />
			</Button>
		</div>
	);
};

// Read-only credentials sit in a KeyValueList: the value, then its copy (and
// reveal) buttons right beside it, instead of a disabled full-width input.
export const CredentialValue = ({
	value,
	secret = false,
	children,
	className,
}: {
	value?: string | number | null;
	secret?: boolean;
	children?: ReactNode;
	className?: string;
}) => {
	const [shown, setShown] = useState(false);
	const text = value === undefined || value === null ? "" : String(value);
	return (
		<span className={cn("flex min-w-0 items-center gap-1", className)}>
			<code className="min-w-0 truncate font-mono text-[13px]">
				{text === "" ? "-" : secret && !shown ? "••••••••••••" : text}
			</code>
			{secret && text !== "" && (
				<Button
					type="button"
					variant="ghost"
					size="icon-xs"
					aria-label={shown ? "Hide value" : "Show value"}
					onClick={() => setShown((v) => !v)}
				>
					{shown ? <EyeOff /> : <Eye />}
				</Button>
			)}
			{text !== "" && (
				<Button
					type="button"
					variant="ghost"
					size="icon-xs"
					aria-label="Copy"
					onClick={() => {
						copy(text);
						toast.success("Copied to clipboard");
					}}
				>
					<Clipboard />
				</Button>
			)}
			{children}
		</span>
	);
};
