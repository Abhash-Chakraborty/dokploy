/**
 * Disk use of containers, and of the applications they make up. Pure, so the
 * browser can add up a group's disk itself.
 */

export type ContainerVolumeDisk = {
	name: string;
	bytes: number | null;
	/** Other containers mount it too. */
	shared: boolean;
};

export type ContainerDisk = {
	/** The container's writable layer (SizeRw). */
	writableBytes: number | null;
	/** Its json-file log and the rotated copies. Null when it can't be read. */
	logBytes: number | null;
	/** The image it runs. Other containers may use the same one. */
	image: { id: string; name: string; bytes: number | null } | null;
	/** Null when Docker gave no mount list for it, so its volumes are unknown. */
	volumes: ContainerVolumeDisk[] | null;
};

export type DiskTotals = {
	/** Writable layers, logs and volumes. Images are left out: they're shared. */
	totalBytes: number;
	writableBytes: number;
	logBytes: number;
	volumeBytes: number;
	/** Each image counted once, shown apart from the total. */
	imageBytes: number;
	/** False when some size was missing, so the total is a lower bound. */
	complete: boolean;
};

/** Docker prints short IDs as the first 12 hex characters. */
export const shortId = (id: string) => id.replace(/^sha256:/, "").slice(0, 12);

/** One container on its own: writable layer, logs and every volume it mounts. */
export const containerDiskTotal = (disk: ContainerDisk): DiskTotals =>
	sumDisk([disk]);

/**
 * Totals for a group of containers. A volume or image several containers
 * use is counted once.
 */
export const sumDisk = (
	disks: readonly (ContainerDisk | null | undefined)[],
): DiskTotals => {
	let writableBytes = 0;
	let logBytes = 0;
	let complete = true;
	const volumes = new Map<string, number | null>();
	const images = new Map<string, number | null>();
	for (const disk of disks) {
		if (!disk) {
			complete = false;
			continue;
		}
		if (disk.writableBytes === null) complete = false;
		else writableBytes += disk.writableBytes;
		if (disk.logBytes === null) complete = false;
		else logBytes += disk.logBytes;
		if (disk.volumes === null) complete = false;
		for (const volume of disk.volumes ?? [])
			volumes.set(volume.name, volume.bytes);
		if (disk.image) images.set(disk.image.id, disk.image.bytes);
	}
	let volumeBytes = 0;
	for (const bytes of volumes.values()) {
		if (bytes === null) complete = false;
		else volumeBytes += bytes;
	}
	let imageBytes = 0;
	for (const bytes of images.values()) imageBytes += bytes ?? 0;
	return {
		totalBytes: writableBytes + logBytes + volumeBytes,
		writableBytes,
		logBytes,
		volumeBytes,
		imageBytes,
		complete,
	};
};
