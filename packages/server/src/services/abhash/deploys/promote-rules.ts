export type PromoteSide = {
	applicationId: string;
	organizationId: string;
	name: string;
	appName: string;
	environmentName: string;
	projectName: string;
	repository?: string | null;
};

/** `repo:tag@sha256:x` becomes `repo@sha256:x`; anything without a digest is null. */
export const pinnedImage = (image: string | null | undefined) => {
	if (!image) return null;
	const at = image.indexOf("@sha256:");
	if (at === -1) return null;
	const name = image.slice(0, at);
	const digest = image.slice(at + 1);
	const slash = name.lastIndexOf("/");
	const colon = name.lastIndexOf(":");
	const repo = colon > slash ? name.slice(0, colon) : name;
	return { ref: `${repo}@${digest}`, repo, digest };
};

const repoOf = (image: string) => {
	const name = image.split("@")[0] ?? image;
	const slash = name.lastIndexOf("/");
	const colon = name.lastIndexOf(":");
	const repo = colon > slash ? name.slice(0, colon) : name;
	return repo.replace(/^(docker\.io\/)?(library\/)?/, "");
};

/** `image` pinned to the digest of its own repository among `repoDigests`, or null. */
export const pinWithRepoDigest = (image: string, repoDigests: string[]) => {
	const repo = repoOf(image);
	const match = repoDigests.find((d) => repoOf(d) === repo);
	const digest = match?.slice(match.indexOf("@sha256:") + 1);
	return digest?.startsWith("sha256:") ? `${image}@${digest}` : null;
};

/**
 * Why `source`'s running image can't go to `target`, or null when it can.
 * `registryHost` is the registry the image was pushed to; without one the
 * image only exists in one server's local Docker, and no other server can
 * pull it.
 */
export const promoteRefusal = (input: {
	source: PromoteSide;
	target: PromoteSide | null;
	runningImage: string | null;
	inRegistry: boolean;
}): string | null => {
	const { source, target } = input;
	if (!target) return "Pick an application to promote to.";
	if (target.applicationId === source.applicationId) {
		return "Pick another application. This one already runs this image.";
	}
	if (target.organizationId !== source.organizationId) {
		return "That application belongs to another organization.";
	}
	if (!input.runningImage) {
		return `${source.name} isn't running, so there is no image to promote. Deploy it first.`;
	}
	if (!input.inRegistry) {
		return `${source.name}'s image only exists on its own server's Docker, so other servers can't pull it. Set a registry (or a default registry in Settings), deploy once, then promote.`;
	}
	if (!pinnedImage(input.runningImage)) {
		return `${source.name}'s running image has no digest yet. Deploy it once more with its registry set, then promote.`;
	}
	return null;
};

const words = (value: string) =>
	value
		.toLowerCase()
		.split(/[^a-z0-9]+/)
		.filter((w) => w.length > 1);

/**
 * How likely `candidate` is the same app in another environment: same
 * repository first, then a shared name.
 */
export const promoteMatchScore = (
	source: PromoteSide,
	candidate: PromoteSide,
) => {
	if (candidate.applicationId === source.applicationId) return -1;
	let score = 0;
	if (source.repository && source.repository === candidate.repository) {
		score += 10;
	}
	if (candidate.name.toLowerCase() === source.name.toLowerCase()) score += 5;
	const shared = words(candidate.name).filter((w) =>
		words(source.name).includes(w),
	).length;
	score += Math.min(shared, 3);
	if (candidate.projectName === source.projectName) score += 2;
	if (candidate.environmentName !== source.environmentName) score += 1;
	return score;
};

export const promoteTitle = (source: PromoteSide, digest: string) =>
	`Promoted from ${source.environmentName}/${source.name} @ ${digest.slice(0, 19)}`;
