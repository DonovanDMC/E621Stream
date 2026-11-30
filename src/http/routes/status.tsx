import Router from "@yiffy/bun-router";

import { getStatus } from "../Status.ts";
import Status from "../views/Status.tsx";
import { render } from "../Views.ts";

// ?log_page=, the status log's page
const logPage = (url: string): number => Number(new URL(url).searchParams.get("log_page")) || 1;

Router.new("/status", "GET")
    .handle(async req => render(<Status data={await getStatus(logPage(req.url))} />));

Router.new("/status.json", "GET")
    .handle(async req => Response.json(await getStatus(logPage(req.url))));
