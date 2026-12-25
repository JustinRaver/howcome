/** Stands for the `process` of Node in the code of howcome; the program does not see it. */
export const process = { cwd: (): string => '/', env: {} as Record<string, string | undefined> };
