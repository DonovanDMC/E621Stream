// what Live uses, kitajs only knows html's own elements
declare namespace JSX {
    interface IntrinsicElements {
        "turbo-frame": HtmlTag & { loading?: "eager" | "lazy"; refresh?: "morph" | "replace"; src?: string; target?: string };
    }
}
