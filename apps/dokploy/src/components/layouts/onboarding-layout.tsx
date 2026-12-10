import { Link } from "@tanstack/react-router";
import { GitFork } from "lucide-react";
import type React from "react";
import { cn } from "~/lib/utils";
import { useWhitelabelingPublic } from "~/utils/hooks/use-whitelabeling";
import { GithubIcon } from "../icons/data-tools-icons";
import { Logo } from "../shared/logo";
import { Button } from "../ui/button";

interface Props {
	children: React.ReactNode;
	/** Overrides the default quote in the left panel (desktop only). */
	leftPanel?: React.ReactNode;
}
export const OnboardingLayout = ({ children, leftPanel }: Props) => {
	const { config: whitelabeling } = useWhitelabelingPublic();
	const appName = whitelabeling?.appName || "Dokploy";
	const appDescription =
		whitelabeling?.appDescription ||
		"\u201CThe Open Source alternative to Netlify, Vercel, Heroku.\u201D";
	const logoUrl =
		whitelabeling?.loginLogoUrl || whitelabeling?.logoUrl || undefined;
	const hideCommunity = !!whitelabeling?.hideCommunityLinks;
	const panelLink = whitelabeling?.loginLinkUrl
		? {
				href: whitelabeling.loginLinkUrl,
				label: whitelabeling.loginLinkLabel || "Learn more",
			}
		: hideCommunity
			? null
			: {
					href: "https://github.com/Abhash-Chakraborty",
					label: whitelabeling?.loginLinkLabel || "View the repository",
				};
	const logoLightUrl =
		whitelabeling?.loginLogoLightUrl ||
		whitelabeling?.logoLightUrl ||
		undefined;

	return (
		<div className="grid min-h-svh w-full lg:grid-cols-2">
			<div className="relative hidden flex-col justify-end p-10 text-primary lg:flex dark:border-r">
				<div className="absolute inset-0 bg-muted" />
				<div
					className={cn(
						"absolute inset-0 opacity-60",
						whitelabeling?.hideLoginGradient && "hidden",
					)}
					style={{
						backgroundImage:
							"radial-gradient(at 20% 20%, rgba(0,124,240,0.25) 0px, transparent 50%), radial-gradient(at 80% 0%, rgba(121,40,202,0.25) 0px, transparent 50%), radial-gradient(at 80% 80%, rgba(255,0,128,0.20) 0px, transparent 50%), radial-gradient(at 0% 80%, rgba(80,227,194,0.25) 0px, transparent 50%)",
					}}
				/>
				<div className="relative z-20 flex max-w-md flex-col gap-3">
					{leftPanel ?? (
						<>
							<blockquote>
								<p className="text-lg leading-7 text-primary">
									{appDescription}
								</p>
							</blockquote>
							{panelLink && (
								<a
									href={panelLink.href}
									target="_blank"
									rel="noopener noreferrer"
									className="inline-flex w-fit items-center gap-2 text-[13px] text-muted-foreground hover:text-primary"
								>
									{!whitelabeling?.loginLinkUrl && (
										<GithubIcon className="size-4" />
									)}
									{panelLink.label}
								</a>
							)}
						</>
					)}
				</div>
			</div>
			<div className="flex min-h-svh flex-col px-6 sm:px-10">
				<div className="flex flex-1 items-center justify-center py-12">
					<div className="flex w-full max-w-sm flex-col gap-8">
						<Link
							to="/"
							className="flex w-fit items-center gap-2.5 text-[15px] font-semibold text-foreground"
						>
							<Logo
								className="size-8"
								logoUrl={logoUrl}
								logoLightUrl={logoLightUrl}
							/>
							{appName}
						</Link>
						<div className="flex flex-col gap-6">{children}</div>
					</div>
				</div>
				<div
					className={cn(
						"mx-auto flex w-full max-w-sm items-center gap-1 pb-6 text-muted-foreground",
						hideCommunity && "hidden",
					)}
				>
					<Button variant="ghost" size="icon-sm" asChild>
						<a
							href="https://github.com/dokploy/dokploy"
							target="_blank"
							rel="noopener noreferrer"
							aria-label="GitHub"
						>
							<GithubIcon className="size-4" />
						</a>
					</Button>
					<Button variant="ghost" size="icon-sm" asChild>
						<a
							href="https://github.com/Abhash-Chakraborty/dokploy"
							target="_blank"
							rel="noopener noreferrer"
							aria-label="Fork repository (Abhash-Chakraborty/dokploy)"
						>
							<GitFork className="size-4" />
						</a>
					</Button>
					<Button variant="ghost" size="icon-sm" asChild>
						<a
							href="https://x.com/getdokploy"
							target="_blank"
							rel="noopener noreferrer"
							aria-label="X (Twitter)"
						>
							<svg
								stroke="currentColor"
								fill="currentColor"
								strokeWidth="0"
								viewBox="0 0 24 24"
								xmlns="http://www.w3.org/2000/svg"
								className="size-4"
								aria-hidden="true"
							>
								<path d="M10.4883 14.651L15.25 21H22.25L14.3917 10.5223L20.9308 3H18.2808L13.1643 8.88578L8.75 3H1.75L9.26086 13.0145L2.31915 21H4.96917L10.4883 14.651ZM16.25 19L5.75 5H7.75L18.25 19H16.25Z" />
							</svg>
							<span className="sr-only">X (Twitter)</span>
						</a>
					</Button>
					<Button variant="ghost" size="icon-sm" asChild>
						<a
							href="https://discord.com/invite/2tBnJ3jDJc"
							target="_blank"
							rel="noopener noreferrer"
							aria-label="Discord"
						>
							<svg
								xmlns="http://www.w3.org/2000/svg"
								viewBox="0 0 48 48"
								width="48px"
								height="48px"
								className="size-[18px]"
								aria-hidden="true"
							>
								<path
									fill="currentColor"
									d="M39.248,10.177c-2.804-1.287-5.812-2.235-8.956-2.778c-0.057-0.01-0.114,0.016-0.144,0.068	c-0.387,0.688-0.815,1.585-1.115,2.291c-3.382-0.506-6.747-0.506-10.059,0c-0.3-0.721-0.744-1.603-1.133-2.291	c-0.03-0.051-0.087-0.077-0.144-0.068c-3.143,0.541-6.15,1.489-8.956,2.778c-0.024,0.01-0.045,0.028-0.059,0.051	c-5.704,8.522-7.267,16.835-6.5,25.044c0.003,0.04,0.026,0.079,0.057,0.103c3.763,2.764,7.409,4.442,10.987,5.554	c0.057,0.017,0.118-0.003,0.154-0.051c0.846-1.156,1.601-2.374,2.248-3.656c0.038-0.075,0.002-0.164-0.076-0.194	c-1.197-0.454-2.336-1.007-3.432-1.636c-0.087-0.051-0.094-0.175-0.014-0.234c0.231-0.173,0.461-0.353,0.682-0.534	c0.04-0.033,0.095-0.04,0.142-0.019c7.201,3.288,14.997,3.288,22.113,0c0.047-0.023,0.102-0.016,0.144,0.017	c0.22,0.182,0.451,0.363,0.683,0.536c0.08,0.059,0.075,0.183-0.012,0.234c-1.096,0.641-2.236,1.182-3.434,1.634	c-0.078,0.03-0.113,0.12-0.075,0.196c0.661,1.28,1.415,2.498,2.246,3.654c0.035,0.049,0.097,0.07,0.154,0.052	c3.595-1.112,7.241-2.79,11.004-5.554c0.033-0.024,0.054-0.061,0.057-0.101c0.917-9.491-1.537-17.735-6.505-25.044	C39.293,10.205,39.272,10.187,39.248,10.177z M16.703,30.273c-2.168,0-3.954-1.99-3.954-4.435s1.752-4.435,3.954-4.435	c2.22,0,3.989,2.008,3.954,4.435C20.658,28.282,18.906,30.273,16.703,30.273z M31.324,30.273c-2.168,0-3.954-1.99-3.954-4.435	s1.752-4.435,3.954-4.435c2.22,0,3.989,2.008,3.954,4.435C35.278,28.282,33.544,30.273,31.324,30.273z"
								/>
							</svg>
							<span className="sr-only">Discord</span>
						</a>
					</Button>
				</div>
			</div>
		</div>
	);
};

export const AuthHeading = ({
	title,
	description,
}: {
	title: React.ReactNode;
	description?: React.ReactNode;
}) => (
	<div className="flex flex-col gap-1">
		<h1 className="text-2xl leading-8 font-semibold tracking-tight">{title}</h1>
		{description && (
			<p className="text-[13px] text-muted-foreground">{description}</p>
		)}
	</div>
);

/** The row of secondary links under an auth form ("Forgot password?", "Sign in"). */
export const AuthLinks = ({ children }: { children: React.ReactNode }) => (
	<div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-[13px] text-muted-foreground [&_a]:underline-offset-4 [&_a:hover]:text-foreground [&_a:hover]:underline [&_button:hover]:text-foreground [&_button:hover]:underline [&_button]:underline-offset-4">
		{children}
	</div>
);
