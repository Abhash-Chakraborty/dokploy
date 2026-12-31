// A connected app is bound to one organization and can be revoked. It must not
// reach anything that mints other credentials, touches the user's account,
// spends money or acts on a different organization.
// The fork's routers that decide who may do what, hold keys, or open a way onto
// a machine. Neither a connected app nor a restricted API key gets near them.
export const ROUTERS_FOR_PEOPLE_ONLY = [
	"abhashScim",
	"abhashSso",
	"access",
	"agents",
	"assistant",
	"backupCrypt",
	"devops",
	"hostAccess",
	"inbox",
	"localTerminal",
	"mesh",
	"recovery",
	"secretMirror",
	"secureNetwork",
];

const BLOCKED_ROUTERS = new Set([
	...ROUTERS_FOR_PEOPLE_ONLY,
	"cloudServer",
	"customRole",
	"licenseKey",
	"mcp",
	"organization",
	"ownershipTransfer",
	"scim",
	"sensitiveAction",
	"sso",
	"stripe",
	"user",
]);

const ALLOWED_PATHS = new Set([
	"organization.active",
	"user.getPermissions",
	"user.getServerMetrics",
	"user.getMonitoringStatus",
	"user.session",
]);

export const isAllowedForOAuthClient = (path: string) =>
	ALLOWED_PATHS.has(path) || !BLOCKED_ROUTERS.has(path.split(".")[0] ?? "");
