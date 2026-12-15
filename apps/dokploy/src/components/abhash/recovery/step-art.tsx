import { Check, KeyRound, LockKeyhole, MousePointer2 } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "~/lib/utils";

/**
 * One small scene per restore step, showing where the click goes. Plain CSS
 * on a 7s loop. Every element's resting style is the finished pose, and the
 * keyframes only describe how it gets there, so with reduced motion the
 * scene shows the result and nothing moves.
 */
const STYLES = `
.ra { --ra-ease: cubic-bezier(.16,1,.3,1); }
.ra-cursor { position:absolute; z-index:5; color:var(--foreground); filter: drop-shadow(0 1px 1px rgb(0 0 0 / .25)); animation: ra-cursor 7s var(--ra-ease) infinite; }
@keyframes ra-cursor {
  0%, 8% { transform: translate(var(--ra-from-x, 60px), var(--ra-from-y, 70px)); }
  38%, 100% { transform: translate(0, 0); }
}
.ra-press { animation: ra-press 7s ease-out infinite; }
@keyframes ra-press {
  0%, 40% { transform: scale(1); }
  43% { transform: scale(.94); }
  48%, 100% { transform: scale(1); }
}
.ra-type { overflow:hidden; white-space:nowrap; animation: ra-type 7s steps(16, end) infinite; }
@keyframes ra-type { 0%, 10% { max-width: 0; } 34%, 100% { max-width: 100%; } }
.ra-after { animation: ra-after 7s var(--ra-ease) infinite; }
@keyframes ra-after { 0%, 46% { opacity: 0; transform: translateY(4px); } 56%, 100% { opacity: 1; transform: none; } }
.ra-select { animation: ra-select 7s var(--ra-ease) infinite; }
@keyframes ra-select { 0%, 42% { background: transparent; border-color: transparent; } 50%, 100% { } }
.ra-shackle { transform-origin: 75% 100%; animation: ra-shackle 7s var(--ra-ease) infinite; }
@keyframes ra-shackle { 0%, 50% { transform: translateY(4px); } 62%, 100% { transform: translateY(0) rotate(0); } }
.ra-bar { transform-origin: left; animation: ra-bar 7s var(--ra-ease) infinite; }
@keyframes ra-bar { 0%, 6% { transform: scaleX(0.04); } 80%, 100% { transform: scaleX(1); } }
.ra-tick-1 { animation: ra-after 7s var(--ra-ease) infinite; animation-delay: -1.6s; }
.ra-tick-2 { animation: ra-after 7s var(--ra-ease) infinite; animation-delay: -0.6s; }
.ra-tick-3 { animation: ra-after 7s var(--ra-ease) infinite; animation-delay: 0.4s; }
.ra-dot { animation: ra-dot 7s var(--ra-ease) infinite; }
@keyframes ra-dot { 0%, 20% { background: var(--muted-foreground); opacity: .4; } 40%, 100% { } }
.ra-dot-2 { animation-delay: .5s; }
.ra-dot-3 { animation-delay: 1s; }
@media (prefers-reduced-motion: reduce) {
  .ra *, .ra-cursor { animation: none !important; }
}
`;

const Frame = ({
	title,
	children,
	className,
}: {
	title: string;
	children: ReactNode;
	className?: string;
}) => (
	<div
		className={cn(
			"relative w-full overflow-hidden rounded-xl border border-border/80 bg-background shadow-[0_12px_32px_-12px_rgb(0_0_0/0.25)]",
			className,
		)}
	>
		<div className="flex items-center gap-1.5 border-b border-border/70 px-3 py-2">
			<span className="size-2 rounded-full bg-muted-foreground/25" />
			<span className="size-2 rounded-full bg-muted-foreground/25" />
			<span className="size-2 rounded-full bg-muted-foreground/25" />
			<span className="ml-2 text-[11px] text-muted-foreground">{title}</span>
		</div>
		<div className="relative p-4">{children}</div>
	</div>
);

const Bar = ({ className }: { className?: string }) => (
	<span
		className={cn("block h-2 rounded-full bg-muted-foreground/15", className)}
	/>
);

const Cursor = ({
	className,
	from = [60, 70],
}: {
	className: string;
	from?: [number, number];
}) => (
	<MousePointer2
		aria-hidden
		className={cn("ra-cursor size-4 fill-background", className)}
		style={
			{
				"--ra-from-x": `${from[0]}px`,
				"--ra-from-y": `${from[1]}px`,
			} as React.CSSProperties
		}
	/>
);

const Field = ({ label, children }: { label: string; children: ReactNode }) => (
	<div className="flex flex-col gap-1">
		<span className="text-[10px] text-muted-foreground">{label}</span>
		<div className="flex h-7 items-center rounded-md border border-border/80 px-2 text-[11px]">
			{children}
		</div>
	</div>
);

const Connect = () => (
	<Frame title="Restore · Connect">
		<div className="flex flex-col gap-2.5">
			<Field label="Endpoint">
				<Bar className="w-36" />
			</Field>
			<Field label="Bucket">
				<span className="ra-type font-mono">dokploy-platform</span>
			</Field>
			<div className="grid grid-cols-2 gap-2">
				<Field label="Access key">
					<Bar className="w-14" />
				</Field>
				<Field label="Secret key">
					<Bar className="w-14" />
				</Field>
			</div>
			<div className="relative mt-1 flex items-center gap-2">
				<span className="ra-press inline-flex h-7 items-center rounded-md bg-primary px-3 text-[11px] font-medium text-primary-foreground">
					Connect
				</span>
				<span className="ra-after inline-flex items-center gap-1 text-[11px] text-emerald-600 dark:text-emerald-400">
					<Check className="size-3" /> 14 backups found
				</span>
				<Cursor className="left-12 top-3" from={[120, -70]} />
			</div>
		</div>
	</Frame>
);

const Pick = () => (
	<Frame title="Restore · Pick a backup">
		<div className="flex flex-col gap-1.5">
			<div className="ra-select relative flex items-center justify-between rounded-md border border-primary/60 bg-primary/5 px-2.5 py-2">
				<div className="flex flex-col gap-0.5">
					<span className="text-[11px] font-medium">Today, 01:45</span>
					<span className="text-[10px] text-muted-foreground">212 MB</span>
				</div>
				<span className="inline-flex items-center gap-1 rounded-full bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
					<LockKeyhole className="size-3" /> keys sealed
				</span>
				<Cursor className="left-24 top-5" from={[40, 110]} />
			</div>
			{[0, 1, 2].map((row) => (
				<div
					key={row}
					className="flex items-center justify-between rounded-md border border-transparent px-2.5 py-2"
				>
					<div className="flex flex-col gap-1.5">
						<Bar className="w-20" />
						<Bar className="w-10" />
					</div>
					<Bar className="w-16" />
				</div>
			))}
		</div>
	</Frame>
);

const Key = () => (
	<div className="relative flex w-full flex-col gap-3">
		<Frame title="Password manager" className="w-[82%]">
			<div className="flex items-center gap-2.5">
				<span className="flex size-7 items-center justify-center rounded-md bg-muted">
					<KeyRound className="size-3.5 text-muted-foreground" />
				</span>
				<div className="flex flex-1 flex-col gap-1">
					<span className="text-[11px] font-medium">Dokploy master key</span>
					<span className="font-mono text-[10px] text-muted-foreground">
						AGE-SECRET-KEY-1••••••••
					</span>
				</div>
				<span className="ra-press relative rounded-md border border-border/80 px-2 py-1 text-[10px]">
					Copy
					<Cursor className="left-5 top-3" from={[-80, 60]} />
				</span>
			</div>
		</Frame>
		<Frame title="Restore · Master key" className="ml-auto w-[82%]">
			<div className="flex items-center gap-2.5">
				<div className="flex h-7 flex-1 items-center rounded-md border border-border/80 px-2">
					<span className="ra-type font-mono text-[10px]">
						AGE-SECRET-KEY-1QF…
					</span>
				</div>
				<svg
					aria-hidden
					viewBox="0 0 24 24"
					className="size-6 text-emerald-600 dark:text-emerald-400"
					fill="none"
					stroke="currentColor"
					strokeWidth="2"
					strokeLinecap="round"
				>
					<rect x="4" y="11" width="16" height="10" rx="2" />
					<path className="ra-shackle" d="M8 11V7a4 4 0 0 1 7.5-2" />
				</svg>
			</div>
			<span className="ra-after mt-2 block text-[11px] text-emerald-600 dark:text-emerald-400">
				Key opens this backup
			</span>
		</Frame>
	</div>
);

const Review = () => (
	<Frame title="Restore · Review">
		<div className="grid grid-cols-2 gap-2">
			{/* Bars, not numbers: the real counts sit right beside this. */}
			{["Projects", "Services", "Servers", "Secrets"].map((label, i) => (
				<div
					key={label}
					className={cn(
						"ra-after rounded-lg border border-border/70 px-3 py-2",
						i === 1 && "ra-tick-1",
						i === 2 && "ra-tick-2",
						i === 3 && "ra-tick-3",
					)}
				>
					<span className="block text-[10px] text-muted-foreground">
						{label}
					</span>
					<Bar className="mt-2 mb-1 h-3 w-8 bg-muted-foreground/25" />
				</div>
			))}
		</div>
	</Frame>
);

const Restore = () => (
	<Frame title="Restore · Restoring">
		<div className="flex flex-col gap-3">
			<div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
				<span className="ra-bar block h-full w-full rounded-full bg-primary" />
			</div>
			{[
				["Download backup", "ra-tick-1"],
				["Restore database", "ra-tick-2"],
				["Put keys back", "ra-tick-3"],
			].map(([label, tick]) => (
				<div key={label} className="flex items-center gap-2 text-[11px]">
					<span
						className={cn(
							tick,
							"flex size-4 items-center justify-center rounded-full bg-emerald-500/15 text-emerald-600 dark:text-emerald-400",
						)}
					>
						<Check className="size-2.5" />
					</span>
					{label}
				</div>
			))}
		</div>
	</Frame>
);

const Done = () => (
	<Frame title="Dokploy · Servers">
		<div className="flex flex-col gap-1.5">
			{["app-server", "db-server", "edge"].map((name, i) => (
				<div
					key={name}
					className="flex items-center justify-between rounded-md px-2 py-1.5"
				>
					<span className="flex items-center gap-2 text-[11px]">
						<span
							className={cn(
								"ra-dot size-2 rounded-full bg-emerald-500",
								i === 1 && "ra-dot-2",
								i === 2 && "ra-dot-3",
							)}
						/>
						{i === 0 ? name : <Bar className="w-20" />}
					</span>
					<Bar className="w-10" />
				</div>
			))}
			<div className="relative mt-1 flex justify-end">
				<span className="ra-press inline-flex h-7 items-center rounded-md bg-primary px-3 text-[11px] font-medium text-primary-foreground">
					Redeploy
				</span>
				<Cursor className="right-1 top-5" from={[-110, -60]} />
			</div>
		</div>
	</Frame>
);

const SCENES = [Connect, Pick, Key, Review, Restore, Done];

export const StepArt = ({
	step,
	className,
}: {
	step: number;
	className?: string;
}) => {
	const Scene = SCENES[step] ?? Connect;
	return (
		<div aria-hidden className={cn("ra relative w-full", className)}>
			<style>{STYLES}</style>
			{/* Remounting on step change restarts the loop at its first beat. */}
			<Scene key={step} />
		</div>
	);
};
