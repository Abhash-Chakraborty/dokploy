import type { SVGProps } from "react";

/**
 * Simplified marks for the mesh providers, drawn inline so the settings page
 * pulls nothing from a third party.
 */
/** NetBird's bird mark, in its own colours, from netbirdio/dashboard. */
export const NetBirdIcon = (props: SVGProps<SVGSVGElement>) => (
	<svg
		viewBox="0 -4 31 31"
		fill="none"
		xmlns="http://www.w3.org/2000/svg"
		aria-hidden="true"
		{...props}
	>
		<title>NetBird</title>
		<path
			d="M21.4631 0.523438C17.8173 0.857913 16.0028 2.95675 15.3171 4.01871L4.66406 22.4734H17.5163L30.1929 0.523438H21.4631Z"
			fill="#F68330"
		/>
		<path
			d="M17.5265 22.4737L0 3.88525C0 3.88525 19.8177 -1.44128 21.7493 15.1738L17.5265 22.4737Z"
			fill="#F68330"
		/>
		<path
			d="M14.9236 4.70563L9.54688 14.0208L17.5158 22.4747L21.7385 15.158C21.0696 9.44682 18.2851 6.32784 14.9236 4.69727"
			fill="#F05252"
		/>
	</svg>
);

/** Tailscale's nine-dot mark: the solid dots draw the T. */
export const TailscaleIcon = (props: SVGProps<SVGSVGElement>) => (
	<svg
		viewBox="0 0 24 24"
		fill="none"
		xmlns="http://www.w3.org/2000/svg"
		aria-hidden="true"
		{...props}
	>
		<title>Tailscale</title>
		{[3, 12, 21].map((cy) =>
			[3, 12, 21].map((cx) => (
				<circle
					key={`${cx}-${cy}`}
					cx={cx}
					cy={cy}
					r="2.6"
					fill="currentColor"
					opacity={cy === 12 || (cy === 21 && cx === 12) ? 1 : 0.3}
				/>
			)),
		)}
	</svg>
);

export const HeadscaleIcon = (props: SVGProps<SVGSVGElement>) => (
	<svg
		viewBox="0 0 24 24"
		fill="none"
		xmlns="http://www.w3.org/2000/svg"
		aria-hidden="true"
		{...props}
	>
		<title>Tailscale with Headscale</title>
		{[5, 12, 19].map((cx) =>
			[5, 12, 19].map((cy) => (
				<circle
					key={`${cx}-${cy}`}
					cx={cx}
					cy={cy}
					r="2.1"
					fill="currentColor"
					opacity={cy === 12 || cx === 12 ? 1 : 0.35}
				/>
			)),
		)}
	</svg>
);

const ICONS = {
	netbird: NetBirdIcon,
	headscale: HeadscaleIcon,
	tailscale: TailscaleIcon,
};

export const MeshIcon = ({
	kind,
	...props
}: SVGProps<SVGSVGElement> & { kind: keyof typeof ICONS }) => {
	const Icon = ICONS[kind];
	return <Icon {...props} />;
};
