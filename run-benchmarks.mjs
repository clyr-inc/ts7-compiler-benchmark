import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const WORK = path.resolve(".");
const COMPILERS = {
  v5: path.join(WORK, "compilers/v5/node_modules/.bin/tsc"),
  v6: path.join(WORK, "compilers/v6/node_modules/.bin/tsc"),
  v7: path.join(WORK, "compilers/v7/node_modules/.bin/tsc"),
};

function readProcStatusVmHwmKb(pid) {
  try {
    const txt = fs.readFileSync(`/proc/${pid}/status`, "utf8");
    const m = txt.match(/^VmHWM:\s+(\d+)\s+kB$/m);
    const rss = txt.match(/^VmRSS:\s+(\d+)\s+kB$/m);
    return Math.max(m ? Number(m[1]) : 0, rss ? Number(rss[1]) : 0);
  } catch {
    return 0;
  }
}

function listChildPids(pid) {
  const out = [];
  try {
    const tasks = fs.readdirSync(`/proc/${pid}/task`);
    for (const tid of tasks) {
      try {
        const children = fs.readFileSync(`/proc/${pid}/task/${tid}/children`, "utf8").trim();
        if (children) {
          for (const c of children.split(/\s+/)) {
            const cpid = Number(c);
            if (cpid > 0) {
              out.push(cpid);
              out.push(...listChildPids(cpid));
            }
          }
        }
      } catch {}
    }
  } catch {}
  return out;
}

function runMeasured(cmd, args, cwd) {
  return new Promise((resolve) => {
    const start = process.hrtime.bigint();
    const child = spawn(cmd, args, { cwd, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d.toString()));
    child.stderr.on("data", (d) => (stderr += d.toString()));

    let peakKb = 0;
    const sample = () => {
      if (!child.pid) return;
      let totalKb = readProcStatusVmHwmKb(child.pid);
      for (const cpid of listChildPids(child.pid)) {
        totalKb += readProcStatusVmHwmKb(cpid);
      }
      if (totalKb > peakKb) peakKb = totalKb;
    };
    sample();
    const timer = setInterval(sample, 15);

    child.on("close", (code) => {
      clearInterval(timer);
      const elapsedMs = Number(process.hrtime.bigint() - start) / 1e6;
      resolve({
        code,
        elapsedMs,
        peakMb: peakKb / 1024,
        stdout: stdout.trim(),
        stderr: stderr.trim(),
      });
    });
  });
}

function median(nums) {
  const s = [...nums].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 === 0 ? (s[mid - 1] + s[mid]) / 2 : s[mid];
}

async function benchSuite(label, fn, runs = 5) {
  // 1 warmup
  const warm = await fn(true);
  if (warm.code !== 0) {
    console.error(`[ERROR] ${label} warmup failed:`, warm.stdout, warm.stderr);
  }
  const times = [];
  const mems = [];
  for (let i = 0; i < runs; i++) {
    const res = await fn(false);
    if (res.code !== 0) {
      throw new Error(`${label} failed on run ${i + 1}: ${res.stdout}\n${res.stderr}`);
    }
    times.push(res.elapsedMs);
    mems.push(res.peakMb);
  }
  return {
    label,
    runs,
    medianMs: Number(median(times).toFixed(1)),
    minMs: Number(Math.min(...times).toFixed(1)),
    maxMs: Number(Math.max(...times).toFixed(1)),
    medianPeakMb: Number(median(mems).toFixed(1)),
  };
}

function countLoc(dir) {
  let files = 0;
  let lines = 0;
  const walk = (d) => {
    for (const ent of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, ent.name);
      if (ent.isDirectory()) {
        if (ent.name !== "dist" && ent.name !== "node_modules") walk(p);
      } else if (ent.name.endsWith(".ts")) {
        files++;
        lines += fs.readFileSync(p, "utf8").split("\n").length;
      }
    }
  };
  walk(dir);
  return { files, lines };
}

async function main() {
  const monolithStats = countLoc(path.join(WORK, "fixtures/monolith"));
  const monorepoStats = countLoc(path.join(WORK, "fixtures/monorepo"));

  console.log("=== ENVIRONMENT ===");
  console.log(
    JSON.stringify({
      node: process.version,
      arch: process.arch,
      platform: process.platform,
      cpus: os.cpus().length,
      memMb: Math.round(os.totalmem() / 1024 / 1024),
      monolithStats,
      monorepoStats,
    })
  );

  const monolithDir = path.join(WORK, "fixtures/monolith");
  const monorepoDir = path.join(WORK, "fixtures/monorepo");

  const results = [];

  // 1. Monolith: cold tsc --noEmit
  for (const [ver, extraArgs] of [
    ["v5", ["--noEmit"]],
    ["v6", ["--noEmit"]],
    ["v7", ["--noEmit"]],
    ["v7-singleThread", ["--noEmit", "--singleThreaded"]],
  ]) {
    const bin = ver.startsWith("v7") ? COMPILERS.v7 : COMPILERS[ver];
    results.push(
      await benchSuite(`monolith_noEmit_${ver}`, () => runMeasured(bin, extraArgs, monolithDir), 5)
    );
  }

  // 2. Monolith: cold tsc (emit JS + d.ts)
  for (const ver of ["v5", "v6", "v7"]) {
    results.push(
      await benchSuite(`monolith_emit_${ver}`, () => {
        fs.rmSync(path.join(monolithDir, "dist"), { recursive: true, force: true });
        return runMeasured(COMPILERS[ver], [], monolithDir);
      }, 5)
    );
  }

  // 3. Monolith: incremental --noEmit (no-change vs leaf edit vs core edit)
  const leafFile = path.join(monolithDir, "src/customers/m01/handler.ts");
  const leafOrig = fs.readFileSync(leafFile, "utf8");
  const coreFile = path.join(monolithDir, "src/shared/core.ts");
  const coreOrig = fs.readFileSync(coreFile, "utf8");
  const tsbuildinfo = path.join(monolithDir, "tsconfig.tsbuildinfo");

  for (const ver of ["v5", "v6", "v7"]) {
    // Prepare baseline incremental cache
    fs.rmSync(tsbuildinfo, { force: true });
    await runMeasured(COMPILERS[ver], ["--incremental", "--noEmit"], monolithDir);

    results.push(
      await benchSuite(`monolith_incr_noop_${ver}`, () => runMeasured(COMPILERS[ver], ["--incremental", "--noEmit"], monolithDir), 5)
    );

    let toggle = 0;
    results.push(
      await benchSuite(`monolith_incr_leaf_${ver}`, () => {
        toggle++;
        fs.writeFileSync(leafFile, `${leafOrig}\nexport const _benchLeaf = ${toggle};\n`, "utf8");
        return runMeasured(COMPILERS[ver], ["--incremental", "--noEmit"], monolithDir);
      }, 5)
    );
    fs.writeFileSync(leafFile, leafOrig, "utf8");
    await runMeasured(COMPILERS[ver], ["--incremental", "--noEmit"], monolithDir);

    results.push(
      await benchSuite(`monolith_incr_core_${ver}`, () => {
        toggle++;
        fs.writeFileSync(coreFile, `${coreOrig}\nexport const _benchCore = ${toggle};\n`, "utf8");
        return runMeasured(COMPILERS[ver], ["--incremental", "--noEmit"], monolithDir);
      }, 5)
    );
    fs.writeFileSync(coreFile, coreOrig, "utf8");
    fs.rmSync(tsbuildinfo, { force: true });
  }

  // 4. Monorepo: cold tsc -b --force
  for (const [ver, extraArgs] of [
    ["v5", ["-b", "--force"]],
    ["v6", ["-b", "--force"]],
    ["v7", ["-b", "--force"]],
    ["v7-singleThread", ["-b", "--force", "--singleThreaded"]],
  ]) {
    const bin = ver.startsWith("v7") ? COMPILERS.v7 : COMPILERS[ver];
    results.push(
      await benchSuite(`monorepo_build_${ver}`, async () => {
        await runMeasured(bin, ["-b", "--clean"], monorepoDir);
        return runMeasured(bin, extraArgs, monorepoDir);
      }, 5)
    );
  }

  console.log("=== BENCHMARKS ===");
  console.log(JSON.stringify(results, null, 2));

  // 5. Compatibility checks
  console.log("=== COMPATIBILITY CHECKS ===");
  const compatCases = [
    "legacy-module-resolution",
    "legacy-target-es5",
    "implicit-strict-default",
    "base-url-only",
  ];
  for (const c of compatCases) {
    const cdir = path.join(WORK, "fixtures/compat", c);
    for (const ver of ["v5", "v6", "v7"]) {
      const res = await runMeasured(COMPILERS[ver], [], cdir);
      console.log(`--- ${c} [${ver}] exit=${res.code} ---`);
      if (res.stdout) console.log(res.stdout);
      if (res.stderr) console.log(res.stderr);
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
