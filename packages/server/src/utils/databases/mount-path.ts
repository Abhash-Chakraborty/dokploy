export const POSTGRES_LEGACY_DATA_PATH = "/var/lib/postgresql/data";

/** The PostgreSQL major version an image runs, or null when its tag doesn't say. */
export const postgresMajorOf = (dockerImage: string): number | null => {
	const ref = dockerImage.trim().split("@")[0] ?? "";
	const slash = ref.lastIndexOf("/");
	const colon = ref.lastIndexOf(":");
	if (colon <= slash) return null;
	const name = ref.slice(slash + 1, colon).toLowerCase();
	const tag = ref.slice(colon + 1).toLowerCase();
	// Its own PGDATA under /home/postgres, whatever the version.
	if (name === "timescaledb-ha") return null;
	const pgPart = tag.match(/(?:^|[-_.])pg(\d+)(?=$|[-_.])/);
	if (pgPart?.[1]) return Number.parseInt(pgPart[1], 10);
	if (name.endsWith("postgres") || name === "postgis") {
		const lead = tag.match(/^(\d+)/);
		if (lead?.[1]) return Number.parseInt(lead[1], 10);
	}
	return null;
};

/** PostgreSQL 18+ keeps its data in /var/lib/postgresql/{version}/docker. */
export const getPostgresDataPath = (dockerImage: string): string => {
	const major = postgresMajorOf(dockerImage);
	return major !== null && major >= 18
		? `/var/lib/postgresql/${major}/docker`
		: POSTGRES_LEGACY_DATA_PATH;
};
