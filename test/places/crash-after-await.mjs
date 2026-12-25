const x = await Promise.resolve(1);
if (x) throw new Error("tla");
