// comfy-gen.mjs - tiny ComfyUI client used to produce the NovaCut Studio UI artwork.
//
// Pipeline: Z-Image-Turbo (8 steps, cfg 1) text-to-image, optional BiRefNet
// cutout (alpha channel) and optional downscale, saved straight into renderer/assets.
//
// Usage:
//   node tools/comfy-gen.mjs --spec tools/comfy-assets.json
//   node tools/comfy-gen.mjs --prompt "..." --out renderer/assets/x.png --width 1024 --height 1024
//
// Requires a running ComfyUI with z_image_turbo_int8_convrot + qwen_3_4b_fp8_mixed
// + ae.safetensors (and birefnet.safetensors for --cutout).
import fs from 'node:fs';
import nodePath from 'node:path';

const argv = process.argv.slice(2);
function arg(name, fallback = undefined) {
  const i = argv.indexOf('--' + name);
  if (i < 0) return fallback;
  const v = argv[i + 1];
  return v === undefined || v.startsWith('--') ? true : v;
}

const SERVER = String(arg('server', process.env.COMFY_SERVER || 'http://192.168.1.162:8188')).replace(/\/+$/, '');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const UNET = 'z_image_turbo_int8_convrot.safetensors';
const CLIP = 'qwen_3_4b_fp8_mixed.safetensors';
const VAE = 'ae.safetensors';
const NEG = 'blurry, low quality, deformed, extra fingers, watermark, text, jpeg artifacts, ugly, oversaturated';

function buildPrompt(job) {
  const w = Math.max(64, Math.round(job.width || 1024));
  const h = Math.max(64, Math.round(job.height || 1024));
  const steps = Math.max(1, Math.round(job.steps || 8));
  const seed = Number.isFinite(Number(job.seed)) ? Math.floor(Number(job.seed)) : Math.floor(Math.random() * 2 ** 31);
  const prompt = {
    1: { class_type: 'UNETLoader', inputs: { unet_name: UNET, weight_dtype: 'default' } },
    2: { class_type: 'CLIPLoader', inputs: { clip_name: CLIP, type: 'lumina2', device: 'default' } },
    3: { class_type: 'VAELoader', inputs: { vae_name: VAE } },
    4: { class_type: 'CLIPTextEncode', inputs: { clip: ['2', 0], text: String(job.prompt || '') } },
    5: { class_type: 'CLIPTextEncode', inputs: { clip: ['2', 0], text: String(job.negative || NEG) } },
    6: { class_type: 'EmptySD3LatentImage', inputs: { width: w, height: h, batch_size: 1 } },
    7: { class_type: 'ModelSamplingAuraFlow', inputs: { model: ['1', 0], shift: Number(job.shift || 3) } },
    8: {
      class_type: 'KSampler',
      inputs: {
        model: ['7', 0], seed, steps, cfg: Number(job.cfg ?? 1),
        sampler_name: job.sampler || 'res_multistep', scheduler: job.scheduler || 'simple',
        positive: ['4', 0], negative: ['5', 0], latent_image: ['6', 0], denoise: 1
      }
    },
    9: { class_type: 'VAEDecode', inputs: { samples: ['8', 0], vae: ['3', 0] } }
  };
  let imageRef = ['9', 0];
  if (job.cutout) {
    prompt['10'] = { class_type: 'LoadBackgroundRemovalModel', inputs: { bg_removal_name: 'birefnet.safetensors' } };
    prompt['11'] = { class_type: 'RemoveBackground', inputs: { bg_removal_model: ['10', 0], image: imageRef } };
    let alphaRef = ['11', 0];
    if (job.invertAlpha) {
      prompt['14'] = { class_type: 'InvertMask', inputs: { mask: alphaRef } };
      alphaRef = ['14', 0];
    }
    prompt['12'] = { class_type: 'JoinImageWithAlpha', inputs: { image: imageRef, alpha: alphaRef } };
    imageRef = ['12', 0];
  }
  if (job.resizeTo) {
    prompt['13'] = {
      class_type: 'ImageScale',
      inputs: {
        image: imageRef, upscale_method: 'lanczos',
        width: Math.round(job.resizeTo), height: Math.round(job.resizeTo * (h / w)), crop: 'disabled'
      }
    };
    imageRef = ['13', 0];
  }
  prompt['99'] = { class_type: 'SaveImage', inputs: { images: imageRef, filename_prefix: 'novacut_' + String(job.name || 'asset').replace(/[^A-Za-z0-9_-]+/g, '_') } };
  return { prompt, seed, width: w, height: h, steps };
}

async function queue(workflow) {
  const res = await fetch(SERVER + '/prompt', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ prompt: workflow, client_id: 'novacut-ui-' + process.pid })
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || json.error) {
    throw new Error('queue failed: ' + JSON.stringify(json.error || json).slice(0, 900));
  }
  if (json.node_errors && Object.keys(json.node_errors).length) {
    throw new Error('node errors: ' + JSON.stringify(json.node_errors).slice(0, 900));
  }
  return json.prompt_id;
}

async function waitFor(promptId, timeoutMs = 15 * 60 * 1000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const r = await fetch(`${SERVER}/history/${promptId}`);
    const hist = await r.json();
    const entry = hist[promptId];
    if (entry) {
      const status = entry.status || {};
      if (status.status_str === 'error' || status.completed === false) {
        if (status.status_str === 'error') throw new Error('generation failed: ' + JSON.stringify(status.messages || {}).slice(0, 900));
      }
      if (status.completed) {
        const images = [];
        for (const outId of Object.keys(entry.outputs || {})) {
          for (const img of entry.outputs[outId].images || []) images.push(img);
        }
        if (images.length) return images;
      }
    }
    await sleep(1000);
  }
  throw new Error('timed out waiting for prompt ' + promptId);
}

async function download(img, outPath) {
  const qs = new URLSearchParams({ filename: img.filename, subfolder: img.subfolder || '', type: img.type || 'output' });
  const res = await fetch(`${SERVER}/view?${qs}`);
  if (!res.ok) throw new Error(`download failed ${res.status} for ${img.filename}`);
  const buf = Buffer.from(await res.arrayBuffer());
  fs.mkdirSync(nodePath.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, buf);
  return buf.length;
}

function loadSpec() {
  const specPath = arg('spec');
  if (specPath) {
    const spec = JSON.parse(fs.readFileSync(String(specPath), 'utf8'));
    return spec.jobs || [];
  }
  const prompt = arg('prompt');
  if (!prompt || prompt === true) throw new Error('either --spec or --prompt is required');
  return [{
    name: arg('name', 'asset'),
    prompt: String(prompt),
    negative: arg('negative'),
    width: Number(arg('width', 1024)),
    height: Number(arg('height', 1024)),
    steps: Number(arg('steps', 8)),
    seed: arg('seed') === undefined ? undefined : Number(arg('seed')),
    cutout: arg('cutout', false) === true || arg('cutout') === 'true',
    invertAlpha: arg('invert-alpha', false) === true || arg('invert-alpha') === 'true',
    resizeTo: arg('resize') === undefined ? undefined : Number(arg('resize')),
    out: String(arg('out', 'renderer/assets/asset.png'))
  }];
}

const jobs = loadSpec();
const results = [];
for (const job of jobs) {
  const outPath = String(job.out || `renderer/assets/${job.name || 'asset'}.png`);
  const t0 = Date.now();
  try {
    const built = buildPrompt(job);
    const promptId = await queue(built.prompt);
    const images = await waitFor(promptId);
    const bytes = await download(images[0], outPath);
    const entry = { ok: true, name: job.name, out: outPath, bytes, seed: built.seed, ms: Date.now() - t0 };
    results.push(entry);
    console.log(JSON.stringify(entry));
  } catch (err) {
    const entry = { ok: false, name: job.name, out: outPath, error: String((err && err.message) || err) };
    results.push(entry);
    console.log(JSON.stringify(entry));
  }
}
const failed = results.filter((r) => !r.ok).length;
console.log(JSON.stringify({ ok: failed === 0, generated: results.length - failed, failed }));
process.exit(failed === 0 ? 0 : 2);
