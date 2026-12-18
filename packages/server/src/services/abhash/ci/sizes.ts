export type CiArch = "x64" | "arm64";

export const SIZE_LABELS: Record<string, { cpus: number; memoryGb: number }> = {
	"dokploy-2cpu": { cpus: 2, memoryGb: 3 },
	"dokploy-4cpu": { cpus: 4, memoryGb: 8 },
	"dokploy-8cpu": { cpus: 8, memoryGb: 16 },
};

// GitHub adds the runner's own arch label to every JIT runner, so a job asking
// for "arm64" only ever reaches an arm64 runner; treat it like dokploy-arm.
const ARCH_LABELS: Record<string, CiArch> = {
	"dokploy-arm": "arm64",
	"dokploy-x64": "x64",
	arm64: "arm64",
	x64: "x64",
};

export type CiPlatform = "linux" | "android" | "macos";

// Android emulator jobs need KVM, which the runner gets from /dev/kvm on a
// Linux x64 server. macOS jobs run natively on a Mac added as a CI host.
const PLATFORM_LABELS: Record<string, CiPlatform> = {
	"dokploy-android": "android",
	"dokploy-macos": "macos",
	macos: "macos",
};

export type CiSize = {
	cpus: number;
	memoryGb: number;
	arch: CiArch | null;
	platform: CiPlatform;
	/** Size and arch labels the runner must register with to be picked. */
	labels: string[];
	/** The size label asked for, or null for the default size. */
	label: string | null;
};

export const isSizeLabel = (label: string): boolean => {
	const lower = label.toLowerCase();
	return (
		lower in SIZE_LABELS || lower in ARCH_LABELS || lower in PLATFORM_LABELS
	);
};

/** The runner size a job's labels ask for, or why they don't make sense. */
export const parseCiSize = (
	labels: string[] | undefined,
	defaults: { cpus: number; memoryGb: number },
): CiSize | { error: string } => {
	const lower = (labels ?? []).map((l) => l.toLowerCase());
	const sizes = [...new Set(lower.filter((l) => l in SIZE_LABELS))];
	const arches = [
		...new Set(
			lower.flatMap((l) => {
				const arch = ARCH_LABELS[l];
				return arch ? [arch] : [];
			}),
		),
	];
	if (sizes.length > 1)
		return { error: `Asks for more than one size: ${sizes.join(", ")}` };
	if (arches.length > 1)
		return { error: "Asks for both arm64 and x64 at once" };
	const platforms = [
		...new Set(
			lower.flatMap((l) => {
				const platform = PLATFORM_LABELS[l];
				return platform ? [platform] : [];
			}),
		),
	];
	if (platforms.length > 1)
		return { error: "Asks for both Android and macOS at once" };
	const platform = platforms[0] ?? "linux";
	if (platform === "android" && arches[0] === "arm64")
		return { error: "The Android emulator needs an x64 server with KVM" };
	const label = sizes[0] ?? null;
	const shape = label ? SIZE_LABELS[label] : undefined;
	return {
		cpus: shape?.cpus ?? defaults.cpus,
		memoryGb: shape?.memoryGb ?? defaults.memoryGb,
		arch: arches[0] ?? (platform === "android" ? "x64" : null),
		platform,
		labels: lower.filter(
			(l) => (l.startsWith("dokploy-") && isSizeLabel(l)) || l === "macos",
		),
		label,
	};
};

export type ServerShape = {
	arch: CiArch | null;
	cpus: number;
	memoryGb: number;
	os?: "linux" | "darwin" | null;
	/** /dev/kvm is there, for the Android emulator. */
	kvm?: boolean;
	/** Container runtimes Docker knows on this server, e.g. runc, runsc. */
	runtimes?: string[];
};

// macOS has no /proc/meminfo; sysctl gives bytes there. The last line lists
// Docker's runtimes, or "-" without Docker.
export const SHAPE_PROBE = [
	"uname -m",
	"getconf _NPROCESSORS_ONLN 2>/dev/null || echo 0",
	"awk '/^MemTotal:/ {print $2}' /proc/meminfo 2>/dev/null || echo $(( $(sysctl -n hw.memsize 2>/dev/null || echo 0) / 1024 ))",
	"uname -s",
	"[ -c /dev/kvm ] && echo kvm || echo nokvm",
	"r=$(docker info --format '{{range $k, $v := .Runtimes}}{{$k}},{{end}}' 2>/dev/null); echo \"${r:--}\"",
].join("; ");

export const parseServerShape = (stdout: string): ServerShape | null => {
	const [
		machine = "",
		cpus = "",
		memKb = "",
		system = "",
		kvm = "",
		runtimes = "",
	] = stdout.trim().split(/\s+/);
	const arch: CiArch | null = /^(aarch64|arm64)$/i.test(machine)
		? "arm64"
		: /^(x86_64|amd64)$/i.test(machine)
			? "x64"
			: null;
	const cores = Number(cpus);
	const kb = Number(memKb);
	if (!Number.isFinite(cores) || cores <= 0 || !Number.isFinite(kb))
		return null;
	return {
		arch,
		cpus: cores,
		memoryGb: kb / 1024 / 1024,
		os: /^darwin$/i.test(system)
			? "darwin"
			: /^linux$/i.test(system)
				? "linux"
				: null,
		kvm: kvm === "kvm",
		runtimes: runtimes
			.split(",")
			.map((r) => r.trim())
			.filter((r) => r && r !== "-"),
	};
};

/** Why a server can never run a job of this size, or null when it can. */
export const sizeMismatch = (
	size: Pick<CiSize, "cpus" | "memoryGb" | "arch"> & {
		platform?: CiPlatform;
	},
	shape: ServerShape | null,
): string | null => {
	const platform = size.platform ?? "linux";
	if (!shape) {
		if (platform !== "linux") return "its platform is unknown";
		return size.arch ? "its CPU architecture is unknown" : null;
	}
	if (platform === "macos" && shape.os !== "darwin") return "it isn't a Mac";
	if (platform !== "macos" && shape.os === "darwin")
		return "it is a Mac, which only takes macOS jobs";
	if (platform === "android" && !shape.kvm) return "it has no /dev/kvm";
	if (size.arch && shape.arch !== size.arch)
		return `it is ${shape.arch ?? "an unknown architecture"}, not ${size.arch}`;
	if (size.cpus > shape.cpus) return `it has ${shape.cpus} CPUs`;
	if (size.memoryGb > shape.memoryGb + 0.5)
		return `it has ${Math.round(shape.memoryGb)} GB of memory`;
	return null;
};
