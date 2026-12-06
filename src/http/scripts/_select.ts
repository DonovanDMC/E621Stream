import { Controller } from "@hotwired/stimulus";

/** Shift clicking a box sets every box between it and the last one clicked the same */
export default class SelectController extends Controller<HTMLElement> {
    static override targets = ["box"];
    private last: HTMLInputElement | null = null;
    declare readonly boxTargets: Array<HTMLInputElement>;

    pick(event: MouseEvent): void {
        const box = event.currentTarget as HTMLInputElement;
        const from = this.last ? this.boxTargets.indexOf(this.last) : -1, to = this.boxTargets.indexOf(box);
        if (event.shiftKey && from !== -1) {
            for (const other of this.boxTargets.slice(Math.min(from, to), Math.max(from, to) + 1)) other.checked = box.checked;
        }
        this.last = box;
    }
}
