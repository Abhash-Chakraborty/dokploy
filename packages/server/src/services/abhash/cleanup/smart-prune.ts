export type CleanupPolicy = {
	imageAgeHours: number;
	buildCacheGb: number;
	buildCacheAgeHours: number;
};

export const DEFAULT_CLEANUP_POLICY: CleanupPolicy = {
	imageAgeHours: 72,
	buildCacheGb: 10,
	buildCacheAgeHours: 168,
};

const int = (value: number, min: number) =>
	Math.max(min, Math.floor(Number.isFinite(value) ? value : min));

/**
 * `docker image prune --all` removes every image without a container. A Swarm
 * service scaled to zero (a stopped app) has no container, so its image went
 * too, and a locally built app then could not start again without a rebuild.
 * This keeps images that any service or container still names, and only
 * removes unused images older than the policy's age.
 */
export const safeImagePrune = (policy: CleanupPolicy) => {
	const hours = int(policy.imageAgeHours, 1);
	return `
docker image prune --force >/dev/null 2>&1 || true
keep=$(mktemp)
{
  docker service ls -q 2>/dev/null | xargs -r docker service inspect --format '{{.Spec.TaskTemplate.ContainerSpec.Image}}' 2>/dev/null | sed 's/@sha256:.*//'
  docker ps -aq 2>/dev/null | xargs -r docker inspect --format '{{.Image}}' 2>/dev/null
} | sort -u | xargs -r docker image inspect --format '{{.Id}}' 2>/dev/null | sort -u > "$keep"
cutoff=$(( $(date +%s) - ${hours} * 3600 ))
removed=0
for id in $(docker image ls -q --no-trunc 2>/dev/null | sort -u); do
  grep -qx "$id" "$keep" && continue
  created=$(docker image inspect --format '{{.Created}}' "$id" 2>/dev/null | cut -d. -f1)
  ts=$(date -d "$created" +%s 2>/dev/null || echo 0)
  [ "$ts" -gt "$cutoff" ] && continue
  docker image rm "$id" >/dev/null 2>&1 && removed=$((removed + 1))
done
rm -f "$keep"
echo "Removed $removed unused images older than ${hours}h; images of stopped services were kept."
`;
};

/**
 * Build cache is what makes the next build fast, so it is trimmed rather than
 * wiped: entries older than the age limit go, then the rest is cut down to
 * the size cap, oldest first.
 */
export const buildCachePrune = (policy: CleanupPolicy) => {
	const hours = int(policy.buildCacheAgeHours, 1);
	const gb = int(policy.buildCacheGb, 0);
	return `
docker builder prune --force --filter "until=${hours}h" >/dev/null 2>&1 || true
if [ ${gb} -eq 0 ]; then
  docker builder prune --all --force >/dev/null 2>&1 || true
else
  docker builder prune --force --max-used-space ${gb}gb >/dev/null 2>&1 \\
    || docker builder prune --force --keep-storage ${gb}gb >/dev/null 2>&1 || true
fi
echo "Build cache trimmed to entries newer than ${hours}h and at most ${gb} GB."
`;
};

/** A read-only summary of what a cleanup would free, for the dry-run view. */
export const cleanupReport = (policy: CleanupPolicy) => {
	const hours = int(policy.imageAgeHours, 1);
	return `
keep=$(mktemp)
{
  docker service ls -q 2>/dev/null | xargs -r docker service inspect --format '{{.Spec.TaskTemplate.ContainerSpec.Image}}' 2>/dev/null | sed 's/@sha256:.*//'
  docker ps -aq 2>/dev/null | xargs -r docker inspect --format '{{.Image}}' 2>/dev/null
} | sort -u | xargs -r docker image inspect --format '{{.Id}}' 2>/dev/null | sort -u > "$keep"
cutoff=$(( $(date +%s) - ${hours} * 3600 ))
images=0; image_bytes=0
dangling=$(docker image ls -q --no-trunc --filter dangling=true 2>/dev/null)
for id in $(docker image ls -q --no-trunc 2>/dev/null | sort -u); do
  grep -qx "$id" "$keep" && continue
  set -- $(docker image inspect --format '{{.Created}} {{.Size}}' "$id" 2>/dev/null)
  if ! printf '%s\n' "$dangling" | grep -qx "$id"; then
    ts=$(date -d "$(echo "$1" | cut -d. -f1)" +%s 2>/dev/null || echo 0)
    [ "$ts" -gt "$cutoff" ] && continue
  fi
  images=$((images + 1)); image_bytes=$((image_bytes + \${2:-0}))
done
rm -f "$keep"
stopped=$(docker ps -aq --filter status=exited --filter status=created 2>/dev/null | wc -l | tr -d ' ')
# "Size|Reclaimable" of the build cache. docker builder du reads only the cache;
# docker system df would size every volume first, which takes minutes on big servers.
cache=$(docker builder du 2>/dev/null | awk -F'\\t+' '/^Total:/ {t=$2} /^Reclaimable:/ {r=$2} END {if (t != "") printf "%s|%s", t, r}')
# Without the Buildx plugin, builder du fails; fall back to the slow but complete answer.
[ -n "$cache" ] || cache=$(docker system df --format '{{.Type}}|{{.Size}}|{{.Reclaimable}}' 2>/dev/null | grep '^Build Cache' | cut -d'|' -f2-)
disk=$(df -P / 2>/dev/null | awk 'NR==2 {gsub("%","",$5); print $5}')
printf '{"images":%s,"imageBytes":%s,"stoppedContainers":%s,"buildCache":"%s","diskUsedPercent":"%s"}\\n' "$images" "$image_bytes" "$stopped" "$cache" "$disk"
`;
};
