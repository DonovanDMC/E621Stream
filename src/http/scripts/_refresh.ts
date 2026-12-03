import { Controller } from "@hotwired/stimulus";

import type { FrameElement } from "@hotwired/turbo";

const FIELDS = "input:not([type=hidden]), textarea, select";

// a field that's focused or filled in would lose what's typed
function editing(root: Element): boolean {
    for (const field of root.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>(FIELDS)) {
        if (field === document.activeElement) return true;
        if (field instanceof HTMLSelectElement) {
            if ([...field.options].some(option => option.selected !== option.defaultSelected)) return true;
        } else if (field instanceof HTMLInputElement && (field.type === "checkbox" || field.type === "radio")) {
            if (field.checked !== field.defaultChecked) return true;
        } else if (field.value !== field.defaultValue) {
            return true;
        }
    }
    return false;
}

/** Reloads the frame it's on every so often, morphed in so only what changed is touched */
export default class RefreshController extends Controller<FrameElement> {
    static override values = { interval: Number };
    private timer: ReturnType<typeof setTimeout> | undefined;
    declare readonly intervalValue: number;

    // an error page or a logged out redirect doesn't have the frame, what's there is kept and it's tried again later
    private readonly missing = (event: Event): void => {
        event.preventDefault();
    };

    private async refresh(): Promise<void> {
        clearTimeout(this.timer);
        if (!editing(this.element)) await this.element.reload().catch(() => null);
        this.schedule();
    }

    private schedule(): void {
        clearTimeout(this.timer);
        if (!document.hidden) this.timer = setTimeout(() => void this.refresh(), this.intervalValue);
    }

    private readonly visibilityChanged = (): void => {
        if (document.hidden) clearTimeout(this.timer);
        else void this.refresh();
    };

    override connect(): void {
        // setting src loads it, unless it's disabled. complete stops enabling it from loading it too, it's what was just rendered
        this.element.disabled = true;
        this.element.src = location.href;
        this.element.setAttribute("complete", "");
        this.element.disabled = false;
        document.addEventListener("visibilitychange", this.visibilityChanged);
        this.element.addEventListener("turbo:frame-missing", this.missing);
        this.schedule();
    }

    override disconnect(): void {
        clearTimeout(this.timer);
        document.removeEventListener("visibilitychange", this.visibilityChanged);
        this.element.removeEventListener("turbo:frame-missing", this.missing);
    }
}
