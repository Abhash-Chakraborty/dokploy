import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { extract, pack } from "tar-stream";
import { docker, paths } from "../../../constants";

const run = promisify(execFile);

export const PREVIEW_IMAGE =
	process.env.DOKPLOY_PREVIEW_IMAGE ?? "chromedp/headless-shell:159.0.8154.59";
const SHOT_BIN =
	process.env.DOKPLOY_SHOT_BIN ?? "/usr/local/lib/dokploy/dokploy-shot";
const ENCODE_BIN =
	process.env.DOKPLOY_PREVIEW_BIN ?? "/usr/local/bin/dokploy-preview";

export const previewsDir = () => path.join(paths().BASE_PATH, "previews");
export const previewDir = (deploymentId: string) =>
	path.join(previewsDir(), deploymentId);

export const PREVIEW_FILES = [
	"desktop.webp",
	"desktop-thumb.webp",
	"mobile.webp",
	"mobile-thumb.webp",
] as const;
export type PreviewFile = (typeof PREVIEW_FILES)[number];

export const previewToolsAvailable = () =>
	existsSync(SHOT_BIN) && existsSync(ENCODE_BIN);

// Chrome starts in the background; dokploy-shot waits for its DevTools port.
// The URLs come in as an environment variable so the shell never parses them.
// Certificate errors are ignored because internal addresses on 443 serve the
// service's own (often self-signed) certificate.
const SCRIPT = [
	"/headless-shell/headless-shell --no-sandbox --use-gl=angle --use-angle=swiftshader",
	"--ignore-certificate-errors --remote-debugging-port=9223 --hide-scrollbars --mute-audio",
	"about:blank >/dev/null 2>&1 &",
	'exec /tmp/dokploy-shot /out --settle "$SHOT_SETTLE" --wait 60000 --timeout 45000',
].join(" ");

const CONTAINER_TIMEOUT_MS = 130_000;

const ensureImage = async () => {
	try {
		await docker.getImage(PREVIEW_IMAGE).inspect();
		return;
	} catch {}
	const stream = await docker.pull(PREVIEW_IMAGE);
	await new Promise<void>((resolve, reject) =>
		docker.modem.followProgress(stream, (error) =>
			error ? reject(error) : resolve(),
		),
	);
};

const tarOf = async (name: string, content: Buffer, mode: number) => {
	const archive = pack();
	archive.entry({ name, mode }, content);
	archive.finalize();
	const chunks: Buffer[] = [];
	for await (const chunk of archive) chunks.push(chunk as Buffer);
	return Buffer.concat(chunks);
};

const untar = async (stream: NodeJS.ReadableStream) => {
	const files = new Map<string, Buffer>();
	const reader = extract();
	const done = new Promise<void>((resolve, reject) => {
		reader.on("entry", (header, body, next) => {
			const chunks: Buffer[] = [];
			body.on("data", (chunk) => chunks.push(chunk as Buffer));
			body.on("end", () => {
				if (header.type === "file") {
					files.set(path.basename(header.name), Buffer.concat(chunks));
				}
				next();
			});
			body.resume();
		});
		reader.on("finish", resolve);
		reader.on("error", reject);
	});
	stream.pipe(reader);
	await done;
	return files;
};

export type ShotSummary = {
	status?: number | null;
	title?: string;
	url?: string;
	error?: string;
	/** Set when no address answered within the wait. */
	unreachable?: boolean;
	/** The page drew nothing (no text, images or canvas) even after a few extra seconds. */
	blank?: boolean;
	/** The page asks to sign in: a password box, or a login address after a redirect. */
	signIn?: boolean;
};

/**
 * Runs one throwaway Chrome container, joined to the networks the targets
 * live on, and returns the two PNGs it took of the first target that answered.
 */
export const takePreview = async (
	targets: { url: string; network?: string }[],
	settleMs: number,
) => {
	await ensureImage();
	const shot = await readFile(SHOT_BIN);
	const container = await docker.createContainer({
		Image: PREVIEW_IMAGE,
		Entrypoint: ["sh", "-c"],
		Cmd: [SCRIPT],
		Env: [
			`SHOT_URLS=${targets.map((target) => target.url).join("\n")}`,
			`SHOT_SETTLE=${Math.round(settleMs)}`,
		],
		Labels: { "dokploy.preview": "true" },
		HostConfig: {
			AutoRemove: false,
			Memory: 1024 * 1024 * 1024,
			NanoCpus: 1_000_000_000,
			ShmSize: 256 * 1024 * 1024,
			ExtraHosts: ["host.docker.internal:host-gateway"],
		},
	});
	try {
		const networks = new Set(
			targets.flatMap((target) =>
				target.network && target.network !== "bridge" ? [target.network] : [],
			),
		);
		for (const network of networks) {
			// A network that refuses outside containers only costs its own targets.
			await docker
				.getNetwork(network)
				.connect({ Container: container.id })
				.catch(() => undefined);
		}
		await container.putArchive(await tarOf("dokploy-shot", shot, 0o755), {
			path: "/tmp",
		});
		await container.start();
		let timer: NodeJS.Timeout | undefined;
		const timeout = new Promise<never>((_, reject) => {
			timer = setTimeout(
				() => reject(new Error("Preview timed out")),
				CONTAINER_TIMEOUT_MS,
			);
		});
		await Promise.race([container.wait(), timeout]).finally(() =>
			clearTimeout(timer),
		);
		const files = await untar(await container.getArchive({ path: "/out" }));
		const summaryFile = files.get("summary.json");
		const summary: ShotSummary = summaryFile
			? JSON.parse(summaryFile.toString("utf8"))
			: { error: "The preview browser exited without a result" };
		return {
			summary,
			desktop: files.get("desktop.png"),
			mobile: files.get("mobile.png"),
		};
	} finally {
		await container.remove({ force: true }).catch(() => undefined);
	}
};

type Encoded = {
	width: number;
	height: number;
	bytes: number;
	diff: number | null;
};

/** Writes <name>.webp and <name>-thumb.webp into `outDir`, diffed against `previous`. */
export const encodeStill = async (options: {
	png: Buffer;
	outDir: string;
	name: "desktop" | "mobile";
	previousThumb?: string;
}) => {
	const scratch = await mkdtemp(path.join(tmpdir(), "dokploy-preview-"));
	try {
		const input = path.join(scratch, `${options.name}.png`);
		await writeFile(input, options.png);
		await mkdir(options.outDir, { recursive: true });
		const args = [input, options.outDir, options.name];
		if (options.name === "desktop")
			args.push("--width", "1440", "--thumb", "480");
		else args.push("--width", "780", "--thumb", "240");
		if (options.previousThumb && existsSync(options.previousThumb)) {
			args.push("--previous", options.previousThumb);
		}
		const { stdout } = await run(ENCODE_BIN, args, { timeout: 30_000 });
		return JSON.parse(stdout.trim()) as Encoded;
	} finally {
		await rm(scratch, { recursive: true, force: true });
	}
};
