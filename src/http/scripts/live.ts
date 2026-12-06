import { Application } from "@hotwired/stimulus";
import * as Turbo from "@hotwired/turbo";

// underscored, so it isn't built as a page script of its own
import RefreshController from "./_refresh.ts";
import SelectController from "./_select.ts";

// only frames, links and forms work the way they always have
Turbo.session.drive = false;

// a morph sets attributes back to the server's, which would close whatever's been opened
document.addEventListener("turbo:before-morph-attribute", (event) => {
    const { attributeName } = (event as CustomEvent<{ attributeName: string }>).detail;
    const target = event.target as Element;
    if (target instanceof HTMLDetailsElement && attributeName === "open") event.preventDefault();
    if (target.matches(".collapse, [data-bs-toggle=collapse]") && ["class", "aria-expanded"].includes(attributeName)) event.preventDefault();
});

const app = Application.start();
app.register("refresh", RefreshController);
app.register("select", SelectController);
