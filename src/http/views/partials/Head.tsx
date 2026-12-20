import Config from "../../../config/Config.ts";

export interface HeadProps {
    /** For embeds, defaults to a short description of the site */
    description?: string;
    /** Relative to the scripts folder, like `pages/not-found` */
    scripts?: Array<string>;
    /** Relative to the styles folder, like `pages/not-found` */
    styles?: Array<string>;
    /** Gets " - E621Stream" added, leave out for just the site name */
    title?: string;
}

const DEFAULT_DESCRIPTION = "A (mostly) live WebSocket stream of what's happening on e621.";

export default function Head({ description = DEFAULT_DESCRIPTION, scripts = [], styles = [], title }: HeadProps): JSX.Element {
    const fullTitle = title === undefined ? "E621Stream" : `${title} - E621Stream`;
    return (
        <head>
            <meta charset="UTF-8" />
            <title safe>{fullTitle}</title>
            <meta name="viewport" content="width=device-width, initial-scale=1.0" />
            <meta name="description" content={description} />
            <meta name="theme-color" content="#a9cbea" />
            <meta property="og:site_name" content="E621Stream" />
            <meta property="og:type" content="website" />
            <meta property="og:title" content={fullTitle} />
            <meta property="og:description" content={description} />
            <meta property="og:image" content={new URL("/icon.png", Config.publicURL).href} />
            <link rel="icon" href="/favicon.ico" />
            <link rel="stylesheet" href="/styles/bootstrap.css" />
            <link rel="stylesheet" href="/styles/index.css" />
            {styles.map(name => <link rel="stylesheet" href={`/styles/${name}.css`} />)}
            <script src="/scripts/bootstrap.js" defer></script>
            {scripts.map(name => <script src={`/scripts/${name}.js`} defer></script>)}
        </head>
    );
}
