import { DEFAULT_LOG_LIMITS, type LogLimits } from "./logic";

let current: LogLimits = DEFAULT_LOG_LIMITS;

/**
 * The Swarm spec is built synchronously on every deploy, so the org's log
 * limits are kept here, refreshed whenever the defaults are read or saved.
 */
export const rememberLogLimits = (limits: LogLimits | undefined) => {
	if (limits) current = limits;
};

export const currentLogLimits = () => current;
