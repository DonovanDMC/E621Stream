import type { PropsWithChildren } from "@kitajs/html";

/** Reloaded every so often while the page is open, the page needs the live script */
export default function Live({ children, id, seconds }: PropsWithChildren<{ id: string; seconds: number }>): JSX.Element {
    return (
        // turbo handles links and forms inside frames even with drive off, these are left to the browser like everywhere else
        <turbo-frame id={id} refresh="morph" data-turbo="false" data-controller="refresh" data-refresh-interval-value={String(seconds * 1000)}>
            {children}
        </turbo-frame>
    );
}
