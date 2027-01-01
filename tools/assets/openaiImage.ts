import type { AssetClass, StylePreset } from '../../src/assets/schemas.ts';
import { OPENAI_BASE, type RequestPreview } from '../llm/routing.ts';
import type { ImageProviderConfig } from './manifestOps.ts';
import type { ImageGenerateRequest } from './providers.ts';

export interface OpenAiImageOptions {
  size?: string;
  quality?: 'low' | 'medium' | 'high' | 'xhigh' | 'max' | 'auto';
  background?: 'transparent' | 'opaque' | 'auto';
}

export interface OpenAiImagePlan {
  preset: StylePreset;
  assetClass: AssetClass;
  options: OpenAiImageOptions;
}

const STANDARD_SIZES = {
  square: '1024x1024',
  landscape: '1536x1024',
  portrait: '1024x1536',
};

function automaticSize(plan: OpenAiImagePlan, cfg: ImageProviderConfig | undefined, custom: boolean): string {
  const sizes = cfg?.sizes ?? STANDARD_SIZES;
  const target = plan.preset.targetResolutions[plan.assetClass];
  if (!target) return plan.assetClass === 'background' ? sizes.landscape : sizes.square;
  const ratio = target.width / target.height;
  if (Math.abs(Math.log(ratio)) < Math.log(1.15)) return sizes.square;
  if (custom) {
    // Keep the preset's aspect ratio within OpenAI's limits, using about one megapixel.
    const clamped = Math.min(3, Math.max(1 / 3, ratio));
    const area = 1024 * 1024;
    let width = Math.round(Math.sqrt(area * clamped) / 16) * 16;
    let height = Math.round(Math.sqrt(area / clamped) / 16) * 16;
    while (width / height > 3) width -= 16;
    while (height / width > 3) height -= 16;
    if (width * height >= 655_360) return `${width}x${height}`;
  }
  return ratio > 1 ? sizes.landscape : sizes.portrait;
}

export function validateOpenAiSize(size: string): string | null {
  if (size === 'auto') return null;
  const match = /^([1-9][0-9]*)x([1-9][0-9]*)$/.exec(size);
  if (!match) return 'size must be WIDTHxHEIGHT or auto';
  const width = Number(match[1]);
  const height = Number(match[2]);
  if (width % 16 !== 0 || height % 16 !== 0) return 'size width and height must be multiples of 16';
  if (width > 3840 || height > 3840) return 'size width and height must not exceed 3840';
  if (width / height > 3 || height / width > 3) return 'size aspect ratio must be between 1:3 and 3:1';
  if (width * height < 655_360 || width * height > 8_294_400) return 'size must contain between 655360 and 8294400 pixels';
  return null;
}

export function buildOpenAiImageRequest(
  req: ImageGenerateRequest,
  plan: OpenAiImagePlan,
  cfg: ImageProviderConfig | undefined,
): RequestPreview {
  const caps = cfg?.models?.[req.model];
  const standard = ['1024x1024', '1536x1024', '1024x1536', 'auto'];
  let size = plan.options.size ?? automaticSize(plan, cfg, caps?.customSizes ?? false);
  if (!caps?.customSizes && !standard.includes(size)) {
    if (size !== 'auto') {
      const [w, h] = size.split('x').map(Number);
      const orientation = w > h * 1.15 ? 'landscape' : h > w * 1.15 ? 'portrait' : 'square';
      size = STANDARD_SIZES[orientation];
    }
  }

  let quality = plan.options.quality ?? plan.preset.imageQuality ?? cfg?.quality?.[plan.assetClass] ?? 'auto';
  if ((quality === 'xhigh' || quality === 'max') && caps && !caps.extraQuality) quality = 'high';

  let background: 'transparent' | 'opaque' | 'auto' =
    plan.options.background ?? (plan.preset.backgroundMode === 'transparent' ? 'transparent' : 'opaque');
  let prompt = req.prompt;
  if (background === 'transparent') {
    if (caps ? caps.transparentBackground : false) {
      prompt += '\nUse a fully transparent background.';
    } else {
      background = 'auto';
    }
  }

  if (caps?.api === 'responses') {
    const imageModel = caps.imageModel ?? cfg?.model ?? req.model;
    const content: Array<Record<string, unknown>> = [
      { type: 'input_text', text: prompt },
      ...req.referenceImages.map((r) => ({
        type: 'input_image',
        image_url: `data:${r.mimeType};base64,${r.base64}`,
      })),
    ];
    const body: Record<string, unknown> = {
      model: req.model,
      input: [{ role: 'user', content }],
      tools: [
        {
          type: 'image_generation',
          model: imageModel,
          size,
          quality,
          background,
          output_format: 'png',
        },
      ],
      tool_choice: { type: 'image_generation' },
    };
    return {
      provider: 'openai',
      model: req.model,
      method: 'POST',
      url: `${OPENAI_BASE}/responses`,
      headers: { 'Content-Type': 'application/json' },
      body,
    };
  }

  const body: Record<string, unknown> = {
    model: req.model,
    prompt,
    n: 1,
    size,
    quality,
    background,
    output_format: 'png',
  };
  const editing = req.referenceImages.length > 0;
  if (editing) {
    body.images = req.referenceImages.map((r) => ({ image_url: `data:${r.mimeType};base64,${r.base64}` }));
  }
  return {
    provider: 'openai',
    model: req.model,
    method: 'POST',
    url: `${OPENAI_BASE}/images/${editing ? 'edits' : 'generations'}`,
    headers: { 'Content-Type': 'application/json' },
    body,
  };
}

/** Replace inline image data with file paths so dry-run output stays readable. */
export function previewRequest(req: RequestPreview, references: readonly { path: string }[] = []): RequestPreview {
  if (Array.isArray(req.body.images)) {
    return {
      ...req,
      body: {
        ...req.body,
        images: references.map((r) => ({ image_url: `<base64 data URL of ${r.path}>` })),
      },
    };
  }
  if (Array.isArray(req.body.input)) {
    let i = 0;
    return {
      ...req,
      body: {
        ...req.body,
        input: req.body.input.map((msg: unknown) => {
          if (!msg || typeof msg !== 'object') return msg;
          const obj = msg as Record<string, unknown>;
          if (!Array.isArray(obj.content)) return msg;
          return {
            ...obj,
            content: obj.content.map((part: unknown) => {
              if (part && typeof part === 'object' && (part as Record<string, unknown>).type === 'input_image') {
                return {
                  type: 'input_image',
                  image_url: `<base64 data URL of ${references[i++]?.path ?? 'reference image'}>`,
                };
              }
              return part;
            }),
          };
        }),
      },
    };
  }
  const contents = req.body.contents;
  if (Array.isArray(contents)) {
    return {
      ...req,
      body: {
        ...req.body,
        contents: contents.map((c: unknown) => {
          if (!c || typeof c !== 'object') return c;
          const obj = c as Record<string, unknown>;
          if (!Array.isArray(obj.parts)) return c;
          let i = 0;
          return {
            ...obj,
            parts: obj.parts.map((part: unknown) => {
              if (part && typeof part === 'object' && 'inlineData' in part) {
                const inline = (part as { inlineData: { mimeType: string } }).inlineData;
                return { inlineData: { mimeType: inline.mimeType, data: `<base64 of ${references[i++]?.path ?? 'reference image'}>` } };
              }
              return part;
            }),
          };
        }),
      },
    };
  }
  return req;
}
