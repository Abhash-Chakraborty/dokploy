import { type RefObject, useEffect } from "react";

const EDGE = 24;

function revealHorizontally(container: HTMLElement, child: HTMLElement) {
	const box = container.getBoundingClientRect();
	const rect = child.getBoundingClientRect();
	if (rect.left < box.left) {
		container.scrollLeft -= box.left - rect.left + EDGE;
	} else if (rect.right > box.right) {
		container.scrollLeft += rect.right - box.right + EDGE;
	}
}

/**
 * For a horizontally scrolling strip of tabs: marks which edges hide more
 * items (the `scroll-fade-x` utility fades them) and keeps the active item,
 * found by `activeSelector`, in view. Scrolls the strip only, never the page.
 */
export function useScrollStrip(
	ref: RefObject<HTMLElement | null>,
	activeSelector: string,
) {
	useEffect(() => {
		const strip = ref.current;
		if (!strip) return;

		const update = () => {
			const max = strip.scrollWidth - strip.clientWidth;
			strip.toggleAttribute("data-overflow-start", strip.scrollLeft > 1);
			strip.toggleAttribute("data-overflow-end", strip.scrollLeft < max - 1);
		};
		const reveal = () => {
			const active = strip.querySelector<HTMLElement>(activeSelector);
			if (active) revealHorizontally(strip, active);
			update();
		};

		reveal();
		strip.addEventListener("scroll", update, { passive: true });
		const resize = new ResizeObserver(update);
		resize.observe(strip);
		const mutations = new MutationObserver(reveal);
		mutations.observe(strip, {
			subtree: true,
			childList: true,
			attributes: true,
			attributeFilter: ["data-selected", "aria-current"],
		});
		return () => {
			strip.removeEventListener("scroll", update);
			resize.disconnect();
			mutations.disconnect();
		};
	}, [ref, activeSelector]);
}
