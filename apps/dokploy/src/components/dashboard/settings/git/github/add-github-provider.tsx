import {
	GITHUB_APP_EVENTS,
	GITHUB_APP_PERMISSIONS,
} from "@dokploy/server/services/abhash/github/app-grants";
import { format } from "date-fns";
import { type ReactNode, useEffect, useState } from "react";
import { GithubIcon } from "~/components/icons/data-tools-icons";
import { Button } from "~/components/ui/button";
import { CardContent } from "~/components/ui/card";
import {
	Dialog,
	DialogContent,
	DialogHeader,
	DialogTitle,
	DialogTrigger,
} from "~/components/ui/dialog";
import { Input } from "~/components/ui/input";
import { Switch } from "~/components/ui/switch";
import { api } from "~/utils/api";
import { DEFAULT_GITHUB_URL, resolveGithubBaseUrl } from "~/utils/github-utils";

export const AddGithubProvider = ({
	trigger,
	defaultOrganization = false,
}: {
	trigger?: ReactNode;
	defaultOrganization?: boolean;
} = {}) => {
	const [isOpen, setIsOpen] = useState(false);
	const { data: activeOrganization } = api.organization.active.useQuery();

	const { data: session } = api.user.session.useQuery();
	const { data } = api.user.get.useQuery();
	const [manifest, setManifest] = useState("");
	const [isOrganization, setIsOrganization] = useState(defaultOrganization);
	const [shareChoice, setShareChoice] = useState<boolean | null>(null);
	const share = shareChoice ?? isOrganization;
	const [organizationName, setOrganization] = useState("");
	const [githubUrl, setGithubUrl] = useState(DEFAULT_GITHUB_URL);

	const { baseUrl, error: githubUrlError } = resolveGithubBaseUrl(githubUrl);

	const state = `gh_init:${activeOrganization?.id}:${session?.user?.id ?? ""}:${share ? "shared" : "private"}`;

	const randomString = () => Math.random().toString(36).slice(2, 8);

	useEffect(() => {
		const url = document.location.origin;
		const manifest = JSON.stringify(
			{
				redirect_url: `${origin}/api/providers/github/setup?organizationId=${activeOrganization?.id ?? ""}&userId=${session?.user?.id ?? ""}&githubUrl=${encodeURIComponent(baseUrl)}`,
				name: `Dokploy-${format(new Date(), "yyyy-MM-dd")}-${randomString()}`,
				url: origin,
				hook_attributes: {
					url: `${url}/api/deploy/github`,
				},
				callback_urls: [`${origin}/api/providers/github/setup`],
				public: false,
				request_oauth_on_install: true,
				default_permissions: GITHUB_APP_PERMISSIONS,
				default_events: GITHUB_APP_EVENTS,
			},
			null,
			4,
		);

		setManifest(manifest);
	}, [activeOrganization?.id, session?.user?.id, baseUrl]);

	return (
		<Dialog open={isOpen} onOpenChange={setIsOpen}>
			<DialogTrigger asChild>
				{trigger ?? (
					<Button variant="outline">
						<GithubIcon className="fill-current text-current" />
						<span>GitHub</span>
					</Button>
				)}
			</DialogTrigger>
			<DialogContent className="sm:max-w-2xl ">
				<DialogHeader>
					<DialogTitle className="flex items-center gap-2">
						GitHub provider <GithubIcon className="size-5" />
					</DialogTitle>
				</DialogHeader>

				<div id="hook-form-add-project" className="grid w-full gap-1">
					<CardContent className="p-0">
						<div className="flex flex-col ">
							<p className="text-muted-foreground text-sm">
								To integrate your GitHub account with our services, you'll need
								to create and install a GitHub app. This process is
								straightforward and only takes a few minutes. Click the button
								below to get started.
							</p>
							<div className="mt-4 flex flex-col gap-4">
								<div className="flex flex-col gap-2">
									<span className="text-sm">GitHub URL</span>
									<Input
										placeholder={DEFAULT_GITHUB_URL}
										value={githubUrl}
										onChange={(e) => setGithubUrl(e.target.value)}
									/>
									<span className="text-muted-foreground text-xs">
										Leave as is for github.com. For GitHub Enterprise, use your
										instance URL (e.g. https://acme.ghe.com or
										https://github.acme.com).
									</span>
									{githubUrlError && (
										<span className="text-destructive text-xs">
											{githubUrlError}
										</span>
									)}
								</div>

								<div className="flex items-start justify-between gap-4 rounded-xl border p-3">
									<div className="flex flex-col gap-1">
										<span className="text-sm">
											Create it under an organization
										</span>
										<span className="text-muted-foreground text-xs">
											The app then belongs to the organization, not your
											personal account. You need to be an owner there.
										</span>
									</div>
									<Switch
										checked={isOrganization}
										onCheckedChange={(checked) => setIsOrganization(checked)}
										aria-label="Create it under an organization"
									/>
								</div>

								{isOrganization && (
									<Input
										required
										placeholder="Organization name, as in github.com/<name>"
										value={organizationName}
										onChange={(e) => setOrganization(e.target.value.trim())}
									/>
								)}

								<div className="flex items-start justify-between gap-4 rounded-xl border p-3">
									<div className="flex flex-col gap-1">
										<span className="text-sm">Share with your team</span>
										<span className="text-muted-foreground text-xs">
											Everyone who can deploy here can use this connection.
											Otherwise only you can.
										</span>
									</div>
									<Switch
										checked={share}
										onCheckedChange={setShareChoice}
										aria-label="Share with your team"
									/>
								</div>
							</div>
							<form
								action={
									isOrganization
										? `${baseUrl}/organizations/${organizationName}/settings/apps/new?state=${state}`
										: `${baseUrl}/settings/apps/new?state=${state}`
								}
								method="post"
							>
								<input
									type="text"
									name="manifest"
									id="manifest"
									defaultValue={manifest}
									className="invisible"
								/>
								<br />

								<div className="flex w-full items-center justify-between">
									<a
										href={
											isOrganization && organizationName
												? `${baseUrl}/organizations/${organizationName}/settings/installations`
												: `${baseUrl}/settings/installations`
										}
										className={`text-muted-foreground text-sm hover:underline duration-300
											 ${
													isOrganization && !organizationName
														? "pointer-events-none opacity-50"
														: ""
}`}
										target="_blank"
										rel="noopener noreferrer"
									>
										Unsure if you already have an app?
									</a>
									<Button
										disabled={
											!!githubUrlError ||
											(isOrganization && organizationName.length < 1)
										}
										type="submit"
										className="self-end"
									>
										Create GitHub app
									</Button>
								</div>
							</form>
						</div>
					</CardContent>
				</div>
			</DialogContent>
		</Dialog>
	);
};
