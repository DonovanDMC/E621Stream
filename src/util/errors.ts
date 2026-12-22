export class AuthError extends Error {
    override name = "AuthError";
    readonly status: number;
    constructor(description: string, status: number) {
        super(`${description} returned ${status}`);
        this.status = status;
    }
}
