const e = new Error("own"); e.stack = "custom";
throw e;
