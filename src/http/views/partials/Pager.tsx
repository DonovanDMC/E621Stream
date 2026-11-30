// pages this close to the current one get a link, the rest are cut down to the first and last
const AROUND = 2;

/** The pages to link to in order, null is a gap */
export function pageNumbers(page: number, pages: number): Array<number | null> {
    const numbers: Array<number | null> = [];
    for (let n = 1; n <= pages; n++) {
        if (n === 1 || n === pages || Math.abs(n - page) <= AROUND) numbers.push(n);
        else if (numbers.at(-1) !== null) numbers.push(null);
    }
    return numbers;
}

/** Nothing when there's only one page */
export default function Pager({ href, label, page, pages }: { href: (page: number) => string; label: string; page: number; pages: number }): JSX.Element {
    if (pages <= 1) return <></>;
    const item = (target: number, text: string, disabled = false): JSX.Element => (
        <li class={["page-item", disabled && "disabled", target === page && text === String(target) && "active"]}>
            {disabled ? <span class="page-link" safe>{text}</span> : <a class="page-link" href={href(target)} safe>{text}</a>}
        </li>
    );
    return (
        <nav aria-label={label}>
            <ul class="pagination pagination-sm flex-wrap">
                {item(page - 1, "Previous", page === 1)}
                {pageNumbers(page, pages).map(n => n === null ? <li class="page-item disabled"><span class="page-link">…</span></li> : item(n, String(n)))}
                {item(page + 1, "Next", page === pages)}
            </ul>
        </nav>
    );
}
