import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { chromium } from "playwright";

const FPS = Number(process.env.FPS || 60);
const ROOT = process.cwd();

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript",
  ".css": "text/css",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".mp4": "video/mp4",
  ".mp3": "audio/mpeg",
  ".m4a": "audio/mp4",
  ".wav": "audio/wav"
};

const server = http.createServer((req, res) => {
  const rel = decodeURIComponent(req.url.split("?")[0]);
  const filePath = path.join(ROOT, rel === "/" ? "index.html" : rel);
  if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    res.writeHead(404);
    return res.end("Not found");
  }
  const ext = path.extname(filePath).toLowerCase();
  res.writeHead(200, { "Content-Type": MIME[ext] || "application/octet-stream" });
  fs.createReadStream(filePath).pipe(res);
});

await new Promise(r => server.listen(0, "127.0.0.1", r));
const port = server.address().port;

// Check both footage/ and the main repo folder for clip1..clip10
const footageDir = path.join(ROOT, "footage");
const footageFiles = fs.existsSync(footageDir) ? fs.readdirSync(footageDir) : [];
const rootFiles = fs.readdirSync(ROOT);
const foundClips = [];

for (let k = 0; k < 10; k++) {
  const re = new RegExp(`^clip${k + 1}\\.(png|jpe?g|webp|mp4|mov)$`, "i");
  const inFootage = footageFiles.find(f => re.test(f));
  const inRoot = rootFiles.find(f => re.test(f));
  const match = inFootage || inRoot;
  if (match) {
    foundClips.push({
      index: k,
      url: inFootage ? `/footage/${encodeURIComponent(match)}` : `/${encodeURIComponent(match)}`,
      isImage: /\.(png|jpe?g|webp)$/i.test(match)
    });
  }
}

console.log(`Found ${foundClips.length}/10 clips.`);
const songFile = ["song.mp3", "song.m4a", "song.wav"].find(f => fs.existsSync(path.join(ROOT, f)));

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 1080 }, deviceScaleFactor: 1 });
await page.goto(`http://127.0.0.1:${port}/index.html`, { waitUntil: "load" });

const duration = await page.evaluate(async (clips) => {
  document.body.classList.add("clean");
  resize();
  for (const c of clips) setSource(c.index, c.url, c.isImage);
  const start = Date.now();
  while (Date.now() - start < 15000) {
    if (clips.every(c => CLIPS[c.index].ready)) break;
    await new Promise(r => setTimeout(r, 100));
  }
  return CONFIG.end;
}, foundClips);

const totalFrames = Math.ceil(duration * FPS);
console.log(`Rendering ${totalFrames} frames (${duration}s @ ${FPS}fps)...`);

const ffArgs = [
  "-y",
  "-f", "image2pipe",
  "-vcodec", "png",
  "-r", String(FPS),
  "-i", "-"
];
if (songFile) ffArgs.push("-i", path.join(ROOT, songFile));
ffArgs.push(
  "-t", String(duration),
  "-c:v", "libx264",
  "-preset", "medium",
  "-crf", "17",
  "-pix_fmt", "yuv420p"
);
if (songFile) ffArgs.push("-c:a", "aac", "-b:a", "192k");
ffArgs.push("-movflags", "+faststart", "output.mp4");

const ffmpeg = spawn("ffmpeg", ffArgs, { stdio: ["pipe", "inherit", "inherit"] });

for (let f = 0; f < totalFrames; f++) {
  const t = Math.min(f / FPS, duration - 0.001);
  await page.evaluate(time => new Promise(resolve => {
    seek(time);
    requestAnimationFrame(() => resolve());
  }), t);

  const png = await page.screenshot({ type: "png" });
  if (!ffmpeg.stdin.write(png)) {
    await new Promise(r => ffmpeg.stdin.once("drain", r));
  }
  if (f % 300 === 0) console.log(`Progress: ${f}/${totalFrames} frames`);
}

ffmpeg.stdin.end();
await new Promise((resolve, reject) => {
  ffmpeg.on("close", code => (code === 0 ? resolve() : reject(new Error(`ffmpeg exited ${code}`))));
});

await browser.close();
server.close();
console.log("Done! Saved output.mp4");

