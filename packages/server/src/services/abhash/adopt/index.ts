import { posix } from "node:path";
import { db } from "@dokploy/server/db";
import {
	abhashSettings,
	applications,
	compose,
	libsql,
	mariadb,
	mongo,
	mysql,
	postgres,
	previewDeployments,
	redis,
} from "@dokploy/server/db/schema";
import {
	execAsync,
	execAsyncRemote,
} from "@dokploy/server/utils/process/execAsync";
import { eq } from "drizzle-orm";
import { nanoid } from "nanoid";
import { quote } from "shell-quote";
import { parse } from "yaml";
import {
	createApplication,
	deployApplication,
	findApplicationById,
	updateApplication,
} from "../../application";
import {
	createCompose,
	deployCompose,
	findComposeById,
	updateCompose,
} from "../../compose";
import { createMount } from "../../mount";
import { createPort } from "../../port";
import { setSetting } from "../flags";
import { applicationFromContainer, type ImageDefaults } from "./application";
import { adoptComposeFile, composeFromContainers } from "./compose";
import {
	type ContainerInfo,
	type DockerInspect,
	groupUnmanaged,
	managedReason,
	parseInspect,
	summarize,
	type UnmanagedContainer,
	type UnmanagedList,
} from "./inspect";
import {
	assertContainerIds,
	type Runner,
	removeCommand,
	runSwitchOver,
	type StoppedContainer,
} from "./switch";

export * from "./application";
export * from "./compose";
export * from "./inspect";
export * from "./switch";

export type AdoptKind = "compose" | "container";

export type AdoptRecord = {
	id: string;
	serverId: string | null;
	kind: AdoptKind;
	/** The compose project name, or the container's name. */
	source: string;
	containerIds: string[];
	serviceType: "compose" | "application";
	serviceId: string;
	projectId: string;
	environmentId: string;
	status: "imported" | "switched" | "removed";
	stopped: StoppedContainer[];
	lastError: string | null;
	createdAt: string;
	updatedAt: string;
};

const q = (value: string) => quote([value]);

export const runnerFor =
	(serverId: string | null): Runner =>
	(command) =>
		serverId
			? execAsyncRemote(serverId, command)
			: execAsync(command, { maxBuffer: 64 * 1024 * 1024 });

const recordsKey = (organizationId: string) =>
	`adopt.records:${organizationId}`;

export const listRecords = async (
	organizationId: string,
): Promise<AdoptRecord[]> => {
	const row = await db.query.abhashSettings.findFirst({
		where: eq(abhashSettings.key, recordsKey(organizationId)),
	});
	const value = row?.value as { records?: AdoptRecord[] } | undefined;
	return value?.records ?? [];
};

const saveRecord = async (organizationId: string, record: AdoptRecord) => {
	const records = (await listRecords(organizationId)).filter(
		(entry) => entry.id !== record.id,
	);
	records.unshift({ ...record, updatedAt: new Date().toISOString() });
	await setSetting(recordsKey(organizationId), {
		records: records.slice(0, 500),
	});
};

export const findRecord = async (organizationId: string, id: string) => {
	const record = (await listRecords(organizationId)).find(
		(entry) => entry.id === id,
	);
	if (!record) throw new Error("Import not found");
	return record;
};

/** Every appName Dokploy has handed out, in any organization. */
export const managedAppNames = async (): Promise<Set<string>> => {
	const tables = [
		applications,
		compose,
		postgres,
		mysql,
		mariadb,
		mongo,
		redis,
		libsql,
		previewDeployments,
	] as const;
	const rows = await Promise.all(
		tables.map((table) => db.select({ appName: table.appName }).from(table)),
	);
	return new Set(rows.flat().map((row) => row.appName));
};

const INSPECT_ALL = `ids=$(docker ps -aq --no-trunc); if [ -n "$ids" ]; then docker inspect $ids 2>/dev/null || true; else echo '[]'; fi`;

export const inspectAll = async (run: Runner): Promise<ContainerInfo[]> => {
	const { stdout } = await run(INSPECT_ALL);
	const text = stdout.trim();
	if (!text) return [];
	return (JSON.parse(text) as DockerInspect[]).map(parseInspect);
};

export const listUnmanaged = async (
	serverId: string | null,
): Promise<UnmanagedList> => {
	const [containers, appNames] = await Promise.all([
		inspectAll(runnerFor(serverId)),
		managedAppNames(),
	]);
	return groupUnmanaged(containers, appNames);
};

/** The containers behind one listed item, refusing anything Dokploy manages. */
const resolveItem = async (
	serverId: string | null,
	kind: AdoptKind,
	name: string,
) => {
	const [all, appNames] = await Promise.all([
		inspectAll(runnerFor(serverId)),
		managedAppNames(),
	]);
	const unmanaged = all.filter((c) => managedReason(c, appNames) === null);
	const containers =
		kind === "compose"
			? unmanaged.filter((c) => c.composeProject === name)
			: unmanaged.filter(
					(c) => !c.composeProject && (c.id === name || c.name === name),
				);
	if (containers.length === 0) {
		throw new Error(
			kind === "compose"
				? `No compose project called ${name} outside Dokploy on this server`
				: `No container ${name} outside Dokploy on this server`,
		);
	}
	return containers;
};

const readImage = async (
	run: Runner,
	imageId: string,
): Promise<ImageDefaults | null> => {
	try {
		const { stdout } = await run(`docker image inspect ${q(imageId)}`);
		const [image] = JSON.parse(stdout) as {
			Config?: {
				Env?: string[] | null;
				Cmd?: string[] | null;
				Entrypoint?: string[] | null;
			};
			RepoDigests?: string[] | null;
		}[];
		if (!image) return null;
		return {
			env: image.Config?.Env ?? [],
			cmd: image.Config?.Cmd ?? null,
			entrypoint: image.Config?.Entrypoint ?? null,
			pullable: (image.RepoDigests ?? []).length > 0,
		};
	} catch {
		return null;
	}
};

const readFile = async (run: Runner, file: string) => {
	const { stdout } = await run(
		`if [ -f ${q(file)} ]; then cat ${q(file)}; else echo __adopt_missing__; fi`,
	);
	return stdout.trim() === "__adopt_missing__" ? null : stdout;
};

const readComposeSource = async (
	run: Runner,
	project: string,
	files: string[],
	workingDir: string | null,
) => {
	if (files.length === 1 && files[0]) {
		return await readFile(run, files[0]);
	}
	if (files.length > 1) {
		try {
			const cd = workingDir ? `cd ${q(workingDir)} && ` : "";
			const flags = files.map((file) => `-f ${q(file)}`).join(" ");
			const { stdout } = await run(
				`${cd}docker compose -p ${q(project)} ${flags} config --no-interpolate`,
			);
			if (stdout.trim()) return stdout;
		} catch {}
		return files[0] ? await readFile(run, files[0]) : null;
	}
	return null;
};

const projectVolumes = async (run: Runner, project: string) => {
	const [labelled, all] = await Promise.all([
		run(
			`docker volume ls --filter ${q(`label=com.docker.compose.project=${project}`)} --format ${q('{{.Name}}\t{{.Label "com.docker.compose.volume"}}')}`,
		),
		run("docker volume ls -q"),
	]);
	const byKey = new Map<string, string>();
	for (const line of labelled.stdout.split("\n")) {
		const [name, key] = line.trim().split("\t");
		if (name && key) byKey.set(key, name);
	}
	return {
		labelledVolumes: byKey,
		existingVolumes: new Set(
			all.stdout
				.split("\n")
				.map((line) => line.trim())
				.filter(Boolean),
		),
	};
};

const envCount = (env: string) =>
	env
		.split("\n")
		.map((line) => line.trim())
		.filter((line) => line && !line.startsWith("#") && line.includes("="))
		.length;

const describeServices = (content: string) => {
	const doc = parse(content) as {
		services?: Record<
			string,
			{
				image?: string;
				build?: unknown;
				ports?: unknown[];
				volumes?: unknown[];
			}
		>;
	};
	const text = (entry: unknown) =>
		typeof entry === "string" || typeof entry === "number"
			? String(entry)
			: entry && typeof entry === "object"
				? Object.entries(entry as Record<string, unknown>)
						.filter(([, value]) => typeof value !== "object")
						.map(([key, value]) => `${key}=${value}`)
						.join(" ")
				: "";
	return Object.entries(doc.services ?? {}).map(([name, service]) => ({
		name,
		image: service?.image ?? (service?.build ? "built from source" : ""),
		ports: (service?.ports ?? []).map(text),
		volumes: (service?.volumes ?? []).map(text),
	}));
};

type ComposeImport = {
	kind: "compose";
	name: string;
	source: "file" | "generated";
	configFiles: string[];
	workingDir: string | null;
	composeFile: string;
	env: string;
	containers: ContainerInfo[];
	reusedVolumes: { key: string; name: string }[];
	notes: string[];
};

type ContainerImport = {
	kind: "container";
	name: string;
	container: ContainerInfo;
	plan: ReturnType<typeof applicationFromContainer>;
};

const buildImport = async (
	serverId: string | null,
	kind: AdoptKind,
	name: string,
): Promise<ComposeImport | ContainerImport> => {
	const run = runnerFor(serverId);
	const containers = await resolveItem(serverId, kind, name);
	if (kind === "container") {
		const container = containers[0] as ContainerInfo;
		const image = await readImage(run, container.imageId);
		return {
			kind,
			name: container.name,
			container,
			plan: applicationFromContainer(container, image),
		};
	}
	const first =
		containers.find((c) => c.composeConfigFiles.length > 0) ?? containers[0];
	const files = first?.composeConfigFiles ?? [];
	const workingDir = first?.composeWorkingDir ?? null;
	let source = await readComposeSource(run, name, files, workingDir);
	let env = "";
	let origin: ComposeImport["source"] = "file";
	if (source === null) {
		origin = "generated";
		const imageEnv = new Map<string, string[]>();
		for (const container of containers) {
			if (imageEnv.has(container.imageId)) continue;
			const image = await readImage(run, container.imageId);
			imageEnv.set(container.imageId, image?.env ?? []);
		}
		const generated = composeFromContainers(name, containers, imageEnv);
		source = generated.content;
		env = generated.env;
	} else if (workingDir) {
		env = (await readFile(run, posix.join(workingDir, ".env"))) ?? "";
	}
	const volumes = await projectVolumes(run, name);
	const adopted = adoptComposeFile(source, {
		project: name,
		workingDir,
		...volumes,
	});
	const notes = [...adopted.notes];
	if (origin === "generated") {
		notes.unshift(
			"The original compose file is gone, so this one is rebuilt from the containers.",
		);
	}
	return {
		kind,
		name,
		source: origin,
		configFiles: files,
		workingDir,
		composeFile: adopted.content,
		env: env.trimEnd(),
		containers,
		reusedVolumes: adopted.reusedVolumes,
		notes,
	};
};

export type ImportPreview =
	| {
			kind: "compose";
			name: string;
			source: "file" | "generated";
			configFiles: string[];
			workingDir: string | null;
			composeFile: string;
			envCount: number;
			services: ReturnType<typeof describeServices>;
			reusedVolumes: { key: string; name: string }[];
			containers: UnmanagedContainer[];
			notes: string[];
	  }
	| {
			kind: "container";
			name: string;
			image: string;
			envCount: number;
			ports: ContainerImport["plan"]["ports"];
			mounts: ContainerImport["plan"]["mounts"];
			restartPolicy: string | null;
			command: string | null;
			args: string[] | null;
			container: UnmanagedContainer;
			notes: string[];
	  };

/** Exactly what an import would create, with env values left out. */
export const previewImport = async (
	serverId: string | null,
	kind: AdoptKind,
	name: string,
): Promise<ImportPreview> => {
	const built = await buildImport(serverId, kind, name);
	if (built.kind === "compose") {
		return {
			kind: "compose",
			name: built.name,
			source: built.source,
			configFiles: built.configFiles,
			workingDir: built.workingDir,
			composeFile: built.composeFile,
			envCount: envCount(built.env),
			services: describeServices(built.composeFile),
			reusedVolumes: built.reusedVolumes,
			containers: built.containers.map(summarize),
			notes: built.notes,
		};
	}
	const { plan } = built;
	return {
		kind: "container",
		name: built.name,
		image: plan.dockerImage,
		envCount: plan.envCount,
		ports: plan.ports,
		mounts: plan.mounts,
		restartPolicy: plan.restartPolicySwarm?.Condition ?? null,
		command: plan.command,
		args: plan.args,
		container: summarize(built.container),
		notes: plan.notes,
	};
};

export const importItem = async ({
	organizationId,
	serverId,
	kind,
	name,
	projectId,
	environmentId,
}: {
	organizationId: string;
	serverId: string | null;
	kind: AdoptKind;
	name: string;
	projectId: string;
	environmentId: string;
}) => {
	const built = await buildImport(serverId, kind, name);
	const description = `Adopted from ${built.kind === "compose" ? "compose project" : "container"} ${built.name}`;
	let serviceId: string;
	let serviceType: AdoptRecord["serviceType"];
	let appName: string;
	if (built.kind === "compose") {
		const created = await createCompose({
			name: built.name,
			appName: built.name.slice(0, 50),
			description,
			environmentId,
			serverId: serverId ?? undefined,
			composeType: "docker-compose",
			sourceType: "raw",
			composeFile: built.composeFile,
		});
		if (built.env) await updateCompose(created.composeId, { env: built.env });
		serviceId = created.composeId;
		serviceType = "compose";
		appName = created.appName;
	} else {
		const { plan } = built;
		const created = await createApplication({
			name: plan.name,
			appName: plan.name.slice(0, 50),
			description,
			environmentId,
			serverId: serverId ?? undefined,
			sourceType: "docker",
		});
		await updateApplication(created.applicationId, {
			dockerImage: plan.dockerImage,
			env: plan.env || null,
			command: plan.command,
			args: plan.args,
			restartPolicySwarm: plan.restartPolicySwarm,
		});
		for (const port of plan.ports) {
			await createPort({ ...port, applicationId: created.applicationId });
		}
		for (const mount of plan.mounts) {
			await createMount({
				...mount,
				serviceType: "application",
				serviceId: created.applicationId,
			});
		}
		serviceId = created.applicationId;
		serviceType = "application";
		appName = created.appName;
	}
	const now = new Date().toISOString();
	const record: AdoptRecord = {
		id: nanoid(),
		serverId,
		kind,
		source: built.name,
		containerIds:
			built.kind === "compose"
				? built.containers.map((c) => c.id)
				: [built.container.id],
		serviceType,
		serviceId,
		projectId,
		environmentId,
		status: "imported",
		stopped: [],
		lastError: null,
		createdAt: now,
		updatedAt: now,
	};
	await saveRecord(organizationId, record);
	return { record, serviceType, serviceId, appName, projectId, environmentId };
};

/** The record's service, or null when someone deleted it since. */
export const serviceOf = async (record: AdoptRecord) => {
	try {
		if (record.serviceType === "compose") {
			const found = await findComposeById(record.serviceId);
			return {
				name: found.name,
				appName: found.appName,
				organizationId: found.environment.project.organizationId,
			};
		}
		const found = await findApplicationById(record.serviceId);
		return {
			name: found.name,
			appName: found.appName,
			organizationId: found.environment.project.organizationId,
		};
	} catch {
		return null;
	}
};

const deployService = async (record: AdoptRecord) => {
	const titleLog = `Adopted ${record.source}`;
	const descriptionLog = "The original containers were stopped first";
	if (record.serviceType === "compose") {
		await updateCompose(record.serviceId, { composeStatus: "running" });
		await deployCompose({
			composeId: record.serviceId,
			titleLog,
			descriptionLog,
		});
	} else {
		await updateApplication(record.serviceId, { applicationStatus: "running" });
		await deployApplication({
			applicationId: record.serviceId,
			titleLog,
			descriptionLog,
		});
	}
};

export const switchOver = async (organizationId: string, recordId: string) => {
	const record = await findRecord(organizationId, recordId);
	if (record.status !== "imported") {
		throw new Error("This import has already been switched over");
	}
	const run = runnerFor(record.serverId);
	const all = await inspectAll(run);
	const appNames = await managedAppNames();
	const originals = all.filter(
		(c) =>
			managedReason(c, appNames) === null &&
			(record.kind === "compose"
				? c.composeProject === record.source
				: record.containerIds.includes(c.id)),
	);
	const running = originals
		.filter((c) => c.running)
		.map((c) => ({ id: c.id, restart: c.restartPolicy.name }));
	const result = await runSwitchOver({
		run,
		containers: running,
		deploy: () => deployService(record),
	});
	await saveRecord(organizationId, {
		...record,
		status: result.ok ? "switched" : "imported",
		stopped: result.ok ? result.stopped : [],
		lastError: result.ok ? null : result.error,
	});
	return result;
};

/** docker rm on exactly the containers this switch-over stopped. */
export const removeOriginals = async (
	organizationId: string,
	recordId: string,
) => {
	const record = await findRecord(organizationId, recordId);
	if (record.status !== "switched") {
		throw new Error("Switch over first; only stopped originals are removed");
	}
	const ids = record.stopped.map((c) => c.id);
	assertContainerIds(ids);
	const run = runnerFor(record.serverId);
	const all = await inspectAll(run);
	const appNames = await managedAppNames();
	const present = all.filter((c) => ids.includes(c.id));
	const running = present.filter((c) => c.running);
	if (running.length > 0) {
		throw new Error(
			`${running.map((c) => c.name).join(", ")} is running again; stop it before removing`,
		);
	}
	if (present.some((c) => managedReason(c, appNames) !== null)) {
		throw new Error("One of these containers is now managed by Dokploy");
	}
	if (present.length > 0) {
		await run(removeCommand(present.map((c) => c.id)));
	}
	await saveRecord(organizationId, { ...record, status: "removed" });
	return { removed: present.map((c) => c.name) };
};
