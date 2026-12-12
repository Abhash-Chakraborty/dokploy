import type {
	DeployPass,
	DeployRequester,
} from "@dokploy/server/services/abhash/deploys/route";

type DeployJob =
	| {
			applicationId: string;
			titleLog: string;
			descriptionLog: string;
			server?: boolean;
			type: "deploy" | "redeploy";
			applicationType: "application";
			serverId?: string;
	  }
	| {
			composeId: string;
			titleLog: string;
			descriptionLog: string;
			server?: boolean;
			type: "deploy" | "redeploy";
			applicationType: "compose";
			serverId?: string;
			freshVolumes?: boolean;
	  }
	| {
			applicationId: string;
			titleLog: string;
			descriptionLog: string;
			server?: boolean;
			type: "deploy" | "redeploy";
			applicationType: "application-preview";
			previewDeploymentId: string;
			serverId?: string;
	  };

export type DeploymentJob = DeployJob & {
	/** Build this once without the build cache. */
	noCache?: boolean;
	/** Server id, or the host's partition key, chosen when the job was queued. */
	buildTarget?: string;
	buildNote?: string;
	/** Missing means an automatic deploy (a push, a webhook). */
	requestedBy?: DeployRequester;
	pass?: DeployPass;
	/** Deploy this pinned image instead of building. */
	promote?: { image: string; sourceApplicationId: string };
};
