import { quoteForShell } from "../ssh/elevate";

/**
 * macOS jobs run the GitHub runner natively on a Mac reached over SSH, since
 * Apple's licence allows macOS only on Apple hardware. Each job gets a copy
 * of the runner (an APFS clone, so it costs no space) that is removed when
 * the job ends.
 */
const ROOT = '"$HOME/.dokploy-ci"';
const jobDir = (id: string) => `"$HOME/.dokploy-ci/jobs/${id}"`;
// Runner.Listener and Runner.Worker start by absolute path, so their
// command lines name the job's folder.
const jobPattern = (id: string) => `/.dokploy-ci/jobs/${id}/`;

const assertId = (id: string) => {
	if (!/^\d{1,20}$/.test(id)) throw new Error(`Bad CI job id: ${id}`);
};

export const MAC_MIN_FREE_GB = 10;

/**
 * Dokploy runs remote commands as root through sudo when it can. The GitHub
 * runner must run as the Mac's login user, in that user's home, so a
 * script elevated that way drops back to the user who logged in.
 */
const asLoginUser = (script: string): string => {
	const quoted = quoteForShell(script);
	return `if [ "$(id -u)" = 0 ] && [ -n "\${SUDO_USER:-}" ] && [ "$SUDO_USER" != root ]; then sudo -n -H -u "$SUDO_USER" sh -c ${quoted}; else sh -c ${quoted}; fi`;
};

/** Downloads the newest GitHub runner for the Mac's CPU unless it's there. */
export const macPrepareScript = (): string => asLoginUser(prepareSteps());

const prepareSteps = (): string =>
	[
		`root=${ROOT}`,
		'[ "$(uname -s)" = Darwin ] || { echo "This server is not a Mac" >&2; exit 1; }',
		'mkdir -p "$root/jobs" "$root/logs" "$root/pids"',
		// Refreshed weekly so jobs don't each update an old runner first.
		'if [ ! -x "$root/runner/run.sh" ] || [ -n "$(find "$root/runner/.installed" -mtime +7 2>/dev/null)" ]; then',
		'  case "$(uname -m)" in arm64) arch=arm64 ;; x86_64) arch=x64 ;; *) echo "Unknown Mac CPU: $(uname -m)" >&2; exit 1 ;; esac',
		`  v=$(curl -fsSL https://api.github.com/repos/actions/runner/releases/latest | sed -n 's/.*"tag_name": *"v\\([^"]*\\)".*/\\1/p' | head -n 1)`,
		'  [ -n "$v" ] || { echo "Could not look up the GitHub runner version" >&2; exit 1; }',
		'  tmp="$root/runner.tmp"; rm -rf "$tmp"; mkdir -p "$tmp"',
		'  curl -fsSL "https://github.com/actions/runner/releases/download/v$v/actions-runner-osx-$arch-$v.tar.gz" | tar -xzf - -C "$tmp"',
		'  touch "$tmp/.installed"',
		'  rm -rf "$root/runner"; mv "$tmp" "$root/runner"',
		"fi",
	].join("\n");

/** Starts one job's runner on the Mac and returns at once. */
export const macLaunchScript = (spec: {
	jobId: string;
	jitConfig: string;
	minFreeGb?: number;
}): string => {
	assertId(spec.jobId);
	const minKb = Math.round((spec.minFreeGb ?? MAC_MIN_FREE_GB) * 1024 * 1024);
	const dir = jobDir(spec.jobId);
	const runCommand = `c=$(cat .jit); rm -f .jit; ./run.sh --jitconfig "$c"; cd /; rm -rf ${dir}`;
	return asLoginUser(
		[
			"set -e",
			prepareSteps(),
			"free_kb=$(df -k \"$HOME\" | awk 'NR==2 {print $4}')",
			`[ "\${free_kb:-0}" -ge ${minKb} ] || { echo "Less than ${spec.minFreeGb ?? MAC_MIN_FREE_GB} GB free on the Mac" >&2; exit 1; }`,
			`rm -rf ${dir}`,
			`cp -Rc "$root/runner" ${dir} 2>/dev/null || cp -R "$root/runner" ${dir}`,
			`cd ${dir}`,
			`( umask 077; printf '%s' ${quoteForShell(spec.jitConfig)} > .jit )`,
			`nohup sh -c ${quoteForShell(runCommand)} > "$root/logs/${spec.jobId}.log" 2>&1 < /dev/null &`,
			`echo $! > "$root/pids/${spec.jobId}"`,
		].join("\n"),
	);
};

/** Stops a job's runner on a Mac and removes its folder; a no-op elsewhere. */
export const macTeardownScript = (id: string): string => {
	const dir = jobDir(id);
	const pid = `"$HOME/.dokploy-ci/pids/${id}"`;
	return asLoginUser(
		[
			`if [ -d ${dir} ] || [ -f ${pid} ]; then`,
			`  kill "$(cat ${pid} 2>/dev/null)" >/dev/null 2>&1 || true`,
			`  pkill -f ${quoteForShell(jobPattern(id))} >/dev/null 2>&1 || true`,
			`  rm -rf ${dir} ${pid}`,
			"fi",
		].join("\n"),
	);
};

/** Folders and logs of finished jobs older than a day, as a safety net. */
export const macSweepScript = (): string =>
	asLoginUser(
		[
			`root=${ROOT}`,
			'[ -d "$root" ] || exit 0',
			'find "$root/logs" -type f -mtime +7 -delete 2>/dev/null || true',
			'for p in "$root"/pids/*; do [ -f "$p" ] || continue; kill -0 "$(cat "$p")" 2>/dev/null && continue; id=$(basename "$p"); rm -rf "$root/jobs/$id" "$p"; done',
		].join("\n"),
	);
