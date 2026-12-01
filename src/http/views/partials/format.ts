const UNITS = ["B", "KB", "MB", "GB", "TB"];
export function bytes(n: number): string {
    let value = n, unit = 0;
    while (value >= 1024 && unit < UNITS.length - 1) {
        value /= 1024;
        unit++;
    }
    return `${value.toFixed(unit === 0 ? 0 : 1)} ${UNITS[unit]}`;
}
