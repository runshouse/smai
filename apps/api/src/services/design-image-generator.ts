import { z } from "zod";
import { cloudflareChatCompletion, cloudflareImageGeneration } from "./cloudflare-ai.js";
import {
  designDocumentVersion,
  getReadableDesignTextColor,
  getDesignPageSize,
  parseDesignDocument,
  type DesignDocument,
  type DesignLayer,
  type DesignPage,
} from "@united-technologies/shared/design-document";

export const imageDesignFormats = [
  "post", "carousel", "story", "poster", "brochure", "flyer", "thumbnail",
  "linkedin-banner", "pinterest-pin", "facebook-cover", "business-card", "festival-greeting", "offer-sale",
] as const;
export type ImageDesignFormat = (typeof imageDesignFormats)[number];

export type DesignReferenceImage = { mimeType: "image/jpeg" | "image/png" | "image/webp"; data: string };
export type DesignCopy = { headline: string; supportingLine: string; callToAction: string; sections: Array<{ title: string; body: string }> };
export type ArtworkGenerationProvider = "groq" | "cloudflare";

export function isPhotorealisticArtworkRequested(brief: string, industry = "", products = "") {
  const photoFirstBusiness = /\b(?:restaurant|food|cafe|café|bakery|catering|healthcare|medical|clinic|hospital|pharma(?:cy)?|real estate|property|automotive|car dealer|vehicle|hotel|travel|fashion|beauty|salon|skincare|jewelry|furniture)\b/i;
  return /\b(?:photorealistic|photo[- ]realistic|realistic|real[- ]life(?:\s+(?:photo|photograph|image))?)\b/i.test(brief) ||
    photoFirstBusiness.test(`${industry} ${products}`);
}

export function selectArtworkProvider(input: {
  photorealistic: boolean;
  groqConfigured: boolean;
  cloudflareConfigured: boolean;
}): ArtworkGenerationProvider | null {
  if (input.photorealistic) return input.cloudflareConfigured ? "cloudflare" : null;
  if (input.groqConfigured) return "groq";
  if (input.cloudflareConfigured) return "cloudflare";
  return null;
}

export function selectArtworkProviders(input: {
  photorealistic: boolean;
  groqConfigured: boolean;
  cloudflareConfigured: boolean;
}): ArtworkGenerationProvider[] {
  const primary = selectArtworkProvider(input);
  if (primary === "groq" && input.cloudflareConfigured) return ["groq", "cloudflare"];
  return primary ? [primary] : [];
}

export function imageAspectRatio(format: ImageDesignFormat) {
  if (format === "linkedin-banner") return "4:1";
  if (format === "facebook-cover") return "21:8";
  if (format === "business-card") return "7:4";
  if (format === "brochure") return "4:3";
  if (format === "thumbnail") return "16:9";
  if (format === "story") return "9:16";
  if (format === "pinterest-pin") return "2:3";
  if (format === "flyer" || format === "poster") return "3:4";
  return "1:1";
}

export function buildImageDesignPrompt(input: {
  prompt: string;
  format: ImageDesignFormat;
  layout?: string;
  photoFirst?: boolean;
  brandName: string;
  brandContext?: string[];
  colors: string[];
  referenceImage?: DesignReferenceImage;
}) {
  const isBrochure = input.format === "brochure";
  const layoutDirection: Record<string, string> = {
    editorial: "A refined editorial composition with strong type hierarchy and generous negative space.",
    split: "A clear split composition: copy-safe brand area on the left and a strong image focal area on the right.",
    bold: "A bold campaign composition with decisive scale, strong contrast, and a prominent hero visual.",
    collage: "An art-directed collage with one dominant image and a smaller secondary image crop, balanced with open copy space.",
    framed: "A calm, framed editorial composition with a contained photo and generous clean margins.",
    magazine: "A premium magazine cover with a large photo above a clean, structured type area.",
    "type-led": "A typography-first campaign with an inset hero image and substantial clear room for copy.",
    triptych: "A three-panel visual story with consistent image treatment and an orderly editorial footer.",
    spotlight: "A spotlight composition with one distinct portrait or product focal image and open copy space.",
    grid: "A precise asymmetric grid with one image block and one contrasting information block.",
    sparkle: "A restrained celebratory composition with small bright accents and a clear focal subject.",
    radiant: "A radiant hero composition with a single central subject, soft light, and controlled visual energy.",
  };
  const photoFirst = Boolean(input.photoFirst);
  return [
    photoFirst
      ? `Create one photorealistic source photograph for a ${input.format.replaceAll("-", " ")}. This is photography to be placed into a design, not a finished graphic, poster, collage, or text layout.`
      : `Create original ${input.format.replaceAll("-", " ")} campaign artwork. Brand identity: ${input.brandName}; do not infer the subject from the name.`,
    `Compose for a ${imageAspectRatio(input.format)} canvas. Keep the primary subject centered and inside a safe crop area.`,
    ...(!photoFirst ? [`Use the brand palette as a guide where it fits: ${input.colors.slice(0, 5).join(", ") || "choose a considered palette"}.`] : []),
    ...(!photoFirst && input.layout && layoutDirection[input.layout] ? [`Visual composition: ${layoutDirection[input.layout]}`] : []),
    ...(!photoFirst && input.brandContext?.length ? ["Use the brand profile only for subtle styling; do not treat it as the subject or override the user brief."] : []),
    input.referenceImage
      ? "Use the attached image as a style and composition reference only. Create a new original image; do not reproduce its brand, wording, people, or exact artwork."
      : "",
    !photoFirst && isBrochure
      ? "Compose a landscape tri-fold brochure cover image with a clear main focal subject and breathing room for editable typography."
      : photoFirst
        ? "Create a believable real-world commercial photograph with natural colors and light, realistic skin texture and anatomy, and crisp subject detail. Avoid illustration, CGI, 3D rendering, plastic skin, heavy color filters, and artificial graphic backgrounds. Keep the main subject large and centered for a tight crop."
        : "Compose a strong focal image with intentional negative space for editable headline and supporting copy; follow the requested format’s natural composition.",
    photoFirst
      ? "Show the exact people, objects, action, and setting requested. Do not substitute a generic product shot or different business scene. Do not tint the photograph with brand colors; editable branding is added separately."
      : "Aim for premium commercial art direction: dimensional objects or photorealistic product imagery when appropriate, believable materials, layered depth, natural lighting, nuanced shadows, and a refined editorial finish. Avoid generic rows of circles, boxes, and stock template geometry.",
    "The user brief overrides brand assumptions and composition presets. Do not add unrequested words, logos, or watermarks. If the brief asks for visible screen content, signage, or labels, render that requested content as part of the scene; the app adds separate editable campaign copy.",
    `Required scene, subject, and action (depict these exactly as the main focal point): ${input.prompt}`,
  ].filter(Boolean).join("\n\n");
}

function parseGeneratedCopy(value: string, requiresSections = true, allowBlankTextFallback = false): DesignCopy {
  let parsed: unknown;
  try {
    parsed = JSON.parse(value.match(/\{[\s\S]*\}/)?.[0] ?? "");
  } catch (error) {
    throw new Error("The artwork provider returned invalid copy JSON. Retry the design.", { cause: error });
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("The artwork provider did not return copy for this design. Retry the design.");
  }
  const envelope = parsed as Record<string, unknown>;
  const source = [envelope.copy, envelope.design, envelope.output]
    .find((value): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value))
    ?? envelope;
  const returnedFields = Object.keys(source).filter((key) => /^[\w-]{1,40}$/.test(key)).slice(0, 10).join(", ");
  const normalizeText = (input: unknown, field: string, maxLength: number, fallback?: string) => {
    const text = typeof input === "string" ? input.trim().replace(/\s+/g, " ") : "";
    if (text.length < 2) {
      if (allowBlankTextFallback && fallback) {
        console.warn("Artwork copy provider returned an empty text field; using editable fallback copy.", { field });
        return fallback;
      }
      throw new Error(`The artwork provider omitted ${field}${returnedFields ? ` (returned fields: ${returnedFields})` : ""}. Retry the design.`);
    }
    if (text.length <= maxLength) return text;
    const truncated = text.slice(0, maxLength - 1);
    const wordBoundary = truncated.lastIndexOf(" ");
    return `${truncated.slice(0, wordBoundary > maxLength * 0.75 ? wordBoundary : truncated.length).trimEnd()}…`;
  };
  const firstNonEmptyText = (...values: unknown[]) =>
    values.find((value): value is string => typeof value === "string" && value.trim().length >= 2);
  let sections: DesignCopy["sections"] = [];
  if (requiresSections) {
    const sourceSections = source.sections ?? source.contentSections ?? source.content_sections;
    if (!Array.isArray(sourceSections) || sourceSections.length !== 6) {
      throw new Error("The artwork provider must return six specific content sections. Retry the design.");
    }
    sections = sourceSections.map((item, index) => {
      if (!item || typeof item !== "object" || Array.isArray(item)) {
        throw new Error(`The artwork provider returned an invalid section ${index + 1}. Retry the design.`);
      }
      const section = item as Record<string, unknown>;
      return {
        title: normalizeText(section.title, `section ${index + 1} title`, 70),
        body: normalizeText(section.body, `section ${index + 1} body`, 220),
      };
    });
  }
  return {
    headline: normalizeText(firstNonEmptyText(source.headline, source.title, source.heading), "headline", 70, "A story worth sharing"),
    supportingLine: normalizeText(firstNonEmptyText(source.supportingLine, source.supporting_line, source.subtitle, source.description), "supporting line", 110, "Thoughtful creative for your audience"),
    callToAction: normalizeText(firstNonEmptyText(source.callToAction, source.call_to_action, source.cta), "call to action", 32, "Learn more"),
    sections,
  };
}

function artworkCanvasSize(format: ImageDesignFormat) {
  if (format === "linkedin-banner") return { width: 1536, height: 384 };
  if (format === "facebook-cover") return { width: 1344, height: 512 };
  if (format === "business-card") return { width: 1344, height: 768 };
  if (format === "story") return { width: 1152, height: 2048 };
  if (format === "thumbnail") return { width: 2048, height: 1152 };
  if (format === "brochure") return { width: 1536, height: 1152 };
  if (format === "pinterest-pin") return { width: 1024, height: 1536 };
  if (format === "flyer" || format === "poster") return { width: 1152, height: 1536 };
  return { width: 1200, height: 1200 };
}

export function sanitizeGroqArtworkSvg(svg: string, format: ImageDesignFormat) {
  const size = artworkCanvasSize(format);
  const fenced = svg.trim().replace(/^```(?:svg|xml)?\s*/i, "").replace(/\s*```$/, "");
  const match = fenced.match(/<svg\b[^>]*>[\s\S]*?<\/svg\s*>/i);
  if (!match || match[0].length > 1_500_000) throw new Error("Groq did not return a usable SVG illustration. Try a simpler visual brief.");
  let safeSvg = match[0];
  if (/<\s*(?:script|foreignObject|iframe|image|a|style)\b|\son[a-z]+\s*=|(?:href|src)\s*=|url\(\s*(?!#)/i.test(safeSvg)) {
    throw new Error("Groq returned unsupported SVG elements. Try again with a vector-only visual brief.");
  }
  safeSvg = safeSvg
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/&(?!#\d+;|#x[\da-f]+;|[a-z][\da-z]+;)/gi, "&amp;")
    .replace(/<svg\b[^>]*>/i, `<svg xmlns="http://www.w3.org/2000/svg" width="${size.width}" height="${size.height}" viewBox="0 0 ${size.width} ${size.height}">`);
  return Buffer.from(safeSvg, "utf8");
}

export async function generateGroqSvgDesign(input: {
  apiKey: string;
  model: string;
  prompt: string;
  format: ImageDesignFormat;
  layout?: string;
  brandName: string;
  brandContext?: string[];
  colors: string[];
  referenceImage?: DesignReferenceImage;
}) {
  const size = artworkCanvasSize(input.format);
  const userText = [
    `Create premium ${input.format.replaceAll("-", " ")} vector artwork for ${input.brandName}. Canvas: ${size.width} by ${size.height}.`,
    `Follow this visual brief exactly: ${input.prompt}`,
    ...(input.layout ? [`Visual composition: ${input.layout}.`] : []),
    `Brand palette: ${input.colors.slice(0, 5).join(", ") || "choose a cohesive professional palette"}.`,
    ...(input.brandContext?.length ? [`Brand context: ${input.brandContext.join("; ")}.`] : []),
    "Create rich, full-bleed SVG illustration with a clear hero subject, deliberate composition, layered depth, gradients, soft shadows, highlights, and refined detail. Favor illustrative 3D depth through SVG gradients and lighting. Avoid generic tile grids and rows of circles.",
    "Do not include headline, body copy, call-to-action text, logos, or watermarks in the artwork unless the user explicitly requests those exact marks. Editable campaign copy will be overlaid by the app.",
    `Return JSON with keys svg, headline, supportingLine, callToAction, sections. svg must be a complete inline SVG sized ${size.width}x${size.height}, viewBox 0 0 ${size.width} ${size.height}. Use only vector tags and local gradients/filters; no external images, fonts, URLs, CSS, scripts, or foreignObject. Keep the SVG under 1.5 MB. sections must be six short objects with title and body.`,
  ].join("\n\n");
  const content: Array<Record<string, unknown>> = [{ type: "text", text: userText }];
  if (input.referenceImage) content.unshift({
    type: "image_url",
    image_url: { url: `data:${input.referenceImage.mimeType};base64,${input.referenceImage.data}` },
  });
  const response = await fetch("https://api.groq.com/openai/v1/chat/completions", {
    method: "POST",
    headers: { Authorization: `Bearer ${input.apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      model: input.model,
      messages: [
        { role: "system", content: "You are an expert editorial illustrator and art director. Return one valid JSON object only. Create original expressive SVG artwork based on the user's brief. Be specific and visually rich." },
        { role: "user", content },
      ],
      response_format: { type: "json_object" },
      temperature: 0.75,
      max_tokens: 7000,
    }),
    signal: AbortSignal.timeout(90_000),
  });
  if (!response.ok) {
    const providerError = await response.text().catch(() => "");
    const error = new Error(`Groq returned HTTP ${response.status}${providerError ? `: ${providerError.slice(0, 280)}` : ""}`) as Error & { status: number };
    error.status = response.status;
    throw error;
  }
  const payload = await response.json() as { choices?: Array<{ message?: { content?: string | null } }> };
  const text = payload.choices?.[0]?.message?.content?.trim();
  if (!text) throw new Error("Groq returned an empty artwork response.");
  let parsed: Record<string, unknown>;
  try {
    const value: unknown = JSON.parse(text);
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Expected JSON object");
    parsed = value as Record<string, unknown>;
  } catch {
    throw new Error("Groq could not return a valid vector design. Try again with a simpler visual brief.");
  }
  if (typeof parsed.svg !== "string") throw new Error("Groq did not return vector artwork. Try again with a simpler visual brief.");
  const copy = parseGeneratedCopy(text);
  return {
    image: sanitizeGroqArtworkSvg(parsed.svg, input.format),
    mimeType: "image/svg+xml",
    copy,
    model: input.model,
  };
}

function generatedCopySchema(sectionCount: number) {
  return z.object({
    headline: z.string().trim().min(2).max(70),
    supportingLine: z.string().trim().min(2).max(110),
    callToAction: z.string().trim().min(2).max(32),
    sections: z.array(z.object({
      title: z.string().trim().min(2).max(70),
      body: z.string().trim().min(2).max(220),
    }).strict()).length(sectionCount),
  }).strict();
}

export async function generateCloudflareArtworkImage(input: {
  accountId: string;
  apiToken: string;
  model: string;
  prompt: string;
  format: ImageDesignFormat;
  layout?: string;
  photoFirst?: boolean;
  brandName: string;
  brandContext?: string[];
  colors: string[];
}) {
  return cloudflareImageGeneration({
    accountId: input.accountId,
    apiToken: input.apiToken,
    model: input.model,
    prompt: buildImageDesignPrompt(input),
    steps: input.photoFirst ? 8 : 4,
  });
}

export async function generateCloudflareImageDesign(input: {
  accountId: string;
  apiToken: string;
  model: string;
  referenceImageModel?: string;
  textModel: string;
  prompt: string;
  format: ImageDesignFormat;
  layout?: string;
  photoFirst?: boolean;
  brandName: string;
  brandContext?: string[];
  colors: string[];
  referenceImage?: DesignReferenceImage;
}) {
  const imageModel = input.referenceImage ? input.referenceImageModel ?? input.model : input.model;
  const image = await cloudflareImageGeneration({
    accountId: input.accountId,
    apiToken: input.apiToken,
    model: imageModel,
    prompt: buildImageDesignPrompt(input),
    ...(input.referenceImage
      ? { imageBase64: input.referenceImage.data, strength: 0.65, numSteps: 20, ...artworkCanvasSize(input.format) }
      : { steps: input.photoFirst ? 8 : 4 }),
  });
  const requiresSections = input.format === "carousel" || input.format === "brochure";
  const sectionCount = requiresSections ? 6 : 0;
  const sectionInstruction = requiresSections
    ? "Include exactly six concise sections, each with a title and body."
    : "Do not include sections; this format only needs the headline, supporting line, and call to action.";
  const copyMessages = [
    { role: "system" as const, content: `Write editable graphic copy based on the user's brief. The brief is the primary source of content; brand identity is secondary and must not turn a scene description into an unrelated promotion. Do not invent products, offers, or factual claims. Every required text field must be a non-empty string; if the brief only describes a visual scene, write concise, neutral copy that complements that scene instead of leaving fields blank. Return only valid JSON with headline, supportingLine, callToAction${requiresSections ? ", and sections" : ""}. ${sectionInstruction} Limit headline to 70 characters, supportingLine to 110, callToAction to 32, each section title to 70, and each section body to 180. Do not place copy inside the generated image.` },
    { role: "user" as const, content: `User brief (primary source): ${input.prompt}\nBrand name (identity only; do not use it to infer products or claims): ${input.brandName}\nDesign format: ${input.format.replaceAll("-", " ")}\n\nReturn one JSON object with headline, supportingLine, callToAction${requiresSections ? ", and sections (six objects, each with title and body)" : ""}. None of these fields may be blank or null. The headline and supporting line must reflect the user's brief, not generic brand advertising. If the brief describes only a scene, write neutral copy inspired by it without inventing claims. Follow the character limits exactly.` },
  ];
  let copy: DesignCopy | undefined;
  let previousResponse: string | undefined;
  let previousValidationError: unknown;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const messages = attempt === 0 || !previousResponse
      ? copyMessages
      : [
          ...copyMessages,
          { role: "assistant" as const, content: previousResponse },
          {
            role: "user" as const,
            content: `The previous response did not satisfy the required copy format: ${previousValidationError instanceof Error ? previousValidationError.message : "invalid JSON"}. Correct it and return only one complete JSON object. Every required text field must contain a non-empty string; if a field was blank, write concise neutral copy based on the user's brief. Include all required fields${requiresSections ? " and exactly six valid sections" : ""}.`,
          },
        ];
    const text = await cloudflareChatCompletion({
      accountId: input.accountId,
      apiToken: input.apiToken,
      model: input.textModel,
      messages,
      responseFormat: { type: "json_object" },
      temperature: 0.7,
      maxTokens: 2048,
      timeoutMs: 60_000,
    });
    try {
      copy = generatedCopySchema(sectionCount).parse(parseGeneratedCopy(text, requiresSections, attempt === 1));
      break;
    } catch (error) {
      previousResponse = text;
      previousValidationError = error;
    }
  }
  if (!copy) throw new Error("Cloudflare Workers AI returned invalid artwork copy after one correction attempt.", { cause: previousValidationError });
  return {
    image,
    mimeType: "image/jpeg",
    copy,
    model: imageModel,
  };
}

function textLayer(id: string, text: string, x: number, y: number, width: number, height: number, size: number, options: { color?: string; weight?: number; letterSpacing?: number; fontFamily?: string } = {}): DesignLayer {
  return {
    id, type: "text", x, y, width, height, text,
    fontFamily: options.fontFamily ?? "Inter, sans-serif", fontSize: size, fontWeight: options.weight ?? 600,
    color: options.color ?? "#FFFFFF", lineHeight: 1.08,
    ...(options.letterSpacing ? { letterSpacing: options.letterSpacing } : {}),
    effects: [{ type: "shadow", color: "#081223", blur: 10, offsetY: 2 }],
  };
}

function imageLayer(id: string, dataUrl: string, width: number, height: number): DesignLayer {
  return { id, type: "image", x: 0, y: 0, width, height, src: dataUrl, fit: "cover" };
}

function textPanel(id: string, x: number, y: number, width: number, height: number, color: string, opacity: number): DesignLayer {
  return { id, type: "shape", shape: "rounded-rectangle", x, y, width, height, radius: 32, fill: color, opacity };
}

function makeFlyerPage(input: { id: string; size: { width: number; height: number }; dataUrl: string; brandName: string; colors: string[]; fonts: string[]; copy: DesignCopy; format: ImageDesignFormat; layout?: string }): DesignPage {
  const { width, height } = input.size;
  const compact = input.format === "post" || input.format === "carousel" || input.format === "festival-greeting" || input.format === "offer-sale";
  const layout = input.layout ?? "editorial";
  const ink = input.colors[0] ?? "#102642";
  const accent = input.colors[1] ?? "#3298ED";
  const paper = input.colors[2] ?? "#F4F0E8";
  const image = (id: string, x: number, y: number, imageWidth: number, imageHeight: number, mask?: "circle" | "rounded-rectangle"): DesignLayer => ({
    id, type: "image", x, y, width: imageWidth, height: imageHeight, src: input.dataUrl, fit: "cover", ...(mask ? { mask } : {}),
  });
  const text = (id: string, value: string, x: number, y: number, w: number, h: number, fontSize: number, color: string, weight = 650): DesignLayer =>
    textLayer(id, value, x, y, w, h, fontSize, { color, weight, fontFamily: id.includes("headline") ? input.fonts[0] : input.fonts[1] });
  const button = (y: number, color: string, foreground = getReadableDesignTextColor(color, "#FFFFFF")): DesignLayer[] => [
    textPanel("cta-panel", width * 0.075, y, width * 0.54, height * 0.065, color, 1),
    text("call-to-action", input.copy.callToAction, width * 0.1, y + height * 0.015, width * 0.49, height * 0.04, Math.max(18, width * 0.022), foreground, 800),
  ];
  if (input.format === "linkedin-banner" || input.format === "facebook-cover") {
    const titleColor = "#FFFFFF";
    return {
      id: `${input.id}-page-1`,
      name: input.format === "linkedin-banner" ? "LinkedIn banner" : "Facebook cover",
      role: "cover",
      width,
      height,
      background: { type: "color", color: ink },
      layers: [
        image("ai-artwork", width * 0.56, 0, width * 0.44, height),
        { id: "banner-rule", type: "shape", shape: "rectangle", x: width * 0.54, y: height * 0.14, width: width * 0.012, height: height * 0.72, fill: accent },
        text("brand-name", input.brandName.toLocaleUpperCase(), width * 0.065, height * 0.13, width * 0.43, height * 0.12, Math.max(15, height * 0.085), accent, 750),
        text("headline", input.copy.headline, width * 0.065, height * 0.3, width * 0.43, height * 0.34, Math.max(28, height * 0.2), titleColor, 800),
        text("supporting-line", input.copy.supportingLine, width * 0.07, height * 0.68, width * 0.42, height * 0.13, Math.max(14, height * 0.075), titleColor, 450),
        text("call-to-action", input.copy.callToAction, width * 0.07, height * 0.87, width * 0.4, height * 0.09, Math.max(13, height * 0.065), accent, 800),
      ],
    };
  }
  if (layout === "split") {
    const splitPaper = getReadableDesignTextColor(paper, "#FFFFFF") === "#FFFFFF" ? "#F5F3EE" : paper;
    const splitInk = getReadableDesignTextColor(splitPaper, ink);
    return {
      id: `${input.id}-page-1`, name: "Split editorial", role: "cover", width, height,
      background: { type: "color", color: splitPaper },
      layers: [
        image("ai-artwork", width * 0.55, 0, width * 0.45, height),
        { id: "split-accent", type: "shape", shape: "rectangle", x: 0, y: height * 0.08, width: width * 0.025, height: height * 0.84, fill: accent },
        text("brand-name", input.brandName.toLocaleUpperCase(), width * 0.075, height * 0.1, width * 0.43, height * 0.045, Math.max(17, width * 0.021), getReadableDesignTextColor(splitPaper, accent), 750),
        text("headline", input.copy.headline, width * 0.075, height * 0.25, width * 0.42, height * 0.26, Math.max(38, width * 0.064), splitInk, 800),
        text("supporting-line", input.copy.supportingLine, width * 0.075, height * 0.57, width * 0.41, height * 0.15, Math.max(18, width * 0.025), splitInk, 450),
        ...button(height * 0.8, accent),
      ],
    };
  }
  if (layout === "framed") {
    return {
      id: `${input.id}-page-1`, name: "Framed studio", role: "cover", width, height,
      background: { type: "color", color: paper },
      layers: [
        { id: "outer-frame", type: "shape", shape: "rectangle", x: width * 0.035, y: height * 0.035, width: width * 0.93, height: height * 0.93, fill: "transparent", stroke: ink, strokeWidth: Math.max(2, width * 0.003) },
        image("ai-artwork", width * 0.1, height * 0.09, width * 0.8, height * 0.47, "rounded-rectangle"),
        text("brand-name", input.brandName.toLocaleUpperCase(), width * 0.1, height * 0.61, width * 0.8, height * 0.04, Math.max(16, width * 0.02), accent, 750),
        text("headline", input.copy.headline, width * 0.1, height * 0.67, width * 0.8, height * 0.14, Math.max(34, width * 0.057), ink, 800),
        text("supporting-line", input.copy.supportingLine, width * 0.1, height * 0.82, width * 0.62, height * 0.08, Math.max(17, width * 0.022), ink, 450),
        text("call-to-action", input.copy.callToAction, width * 0.73, height * 0.87, width * 0.17, height * 0.04, Math.max(14, width * 0.017), accent, 800),
      ],
    };
  }
  if (layout === "magazine") {
    return {
      id: `${input.id}-page-1`, name: "Magazine cover", role: "cover", width, height,
      background: { type: "color", color: paper },
      layers: [
        image("ai-artwork", width * 0.04, height * 0.04, width * 0.92, height * 0.55),
        text("brand-name", input.brandName.toLocaleUpperCase(), width * 0.08, height * 0.64, width * 0.84, height * 0.035, Math.max(15, width * 0.018), accent, 750),
        text("headline", input.copy.headline, width * 0.08, height * 0.7, width * 0.84, height * 0.13, Math.max(34, width * 0.06), ink, 800),
        text("supporting-line", input.copy.supportingLine, width * 0.08, height * 0.85, width * 0.65, height * 0.08, Math.max(17, width * 0.022), ink, 450),
        text("call-to-action", input.copy.callToAction, width * 0.74, height * 0.88, width * 0.18, height * 0.04, Math.max(14, width * 0.016), accent, 800),
      ],
    };
  }
  if (layout === "spotlight") {
    const photoSize = Math.min(width * 0.48, height * 0.48);
    return {
      id: `${input.id}-page-1`, name: "Spotlight", role: "cover", width, height,
      background: { type: "color", color: paper },
      layers: [
        { id: "spotlight-ring", type: "shape", shape: "circle", x: width * 0.55, y: height * 0.12, width: photoSize * 1.12, height: photoSize * 1.12, fill: "transparent", stroke: accent, strokeWidth: Math.max(5, width * 0.012) },
        image("ai-artwork", width * 0.57, height * 0.14, photoSize, photoSize, "circle"),
        text("brand-name", input.brandName.toLocaleUpperCase(), width * 0.075, height * 0.1, width * 0.45, height * 0.04, Math.max(15, width * 0.018), accent, 750),
        text("headline", input.copy.headline, width * 0.075, height * 0.29, width * 0.47, height * 0.25, Math.max(34, width * 0.06), ink, 800),
        text("supporting-line", input.copy.supportingLine, width * 0.075, height * 0.59, width * 0.48, height * 0.15, Math.max(16, width * 0.022), ink, 450),
        ...button(height * 0.82, accent),
      ],
    };
  }
  if (layout === "collage") {
    return {
      id: `${input.id}-page-1`, name: "Editorial collage", role: "cover", width, height,
      background: { type: "color", color: ink },
      layers: [
        image("ai-artwork-main", width * 0.38, height * 0.08, width * 0.54, height * 0.56, "rounded-rectangle"),
        image("ai-artwork-detail", width * 0.08, height * 0.53, width * 0.32, height * 0.25, "rounded-rectangle"),
        text("brand-name", input.brandName.toLocaleUpperCase(), width * 0.08, height * 0.08, width * 0.48, height * 0.04, Math.max(15, width * 0.018), accent, 750),
        text("headline", input.copy.headline, width * 0.08, height * 0.17, width * 0.56, height * 0.29, Math.max(32, width * 0.055), "#FFFFFF", 800),
        text("supporting-line", input.copy.supportingLine, width * 0.45, height * 0.69, width * 0.47, height * 0.1, Math.max(16, width * 0.02), "#FFFFFF", 450),
        ...button(height * 0.86, accent),
      ],
    };
  }
  if (layout === "bold") {
    return {
      id: `${input.id}-page-1`, name: "Bold campaign", role: "cover", width, height,
      background: { type: "color", color: ink },
      layers: [
        image("ai-artwork", width * 0.43, height * 0.08, width * 0.5, height * 0.56, "rounded-rectangle"),
        { id: "bold-accent", type: "shape", shape: "rectangle", x: 0, y: height * 0.72, width, height: height * 0.28, fill: accent },
        text("brand-name", input.brandName.toLocaleUpperCase(), width * 0.075, height * 0.08, width * 0.4, height * 0.04, Math.max(15, width * 0.018), "#FFFFFF", 750),
        text("headline", input.copy.headline, width * 0.075, height * 0.22, width * 0.66, height * 0.31, Math.max(38, width * 0.074), "#FFFFFF", 850),
        text("supporting-line", input.copy.supportingLine, width * 0.075, height * 0.59, width * 0.8, height * 0.09, Math.max(17, width * 0.023), "#FFFFFF", 450),
        text("call-to-action", input.copy.callToAction, width * 0.075, height * 0.83, width * 0.78, height * 0.07, Math.max(20, width * 0.027), ink, 800),
      ],
    };
  }
  if (layout === "triptych") {
    return {
      id: `${input.id}-page-1`, name: "Three-panel story", role: "cover", width, height,
      background: { type: "color", color: paper },
      layers: [
        ...[0, 1, 2].map((index) => image(`triptych-image-${index + 1}`, index * width / 3, height * 0.04, width / 3, height * 0.51)),
        { id: "triptych-rule", type: "shape", shape: "rectangle", x: width * 0.075, y: height * 0.62, width: width * 0.12, height: 7, fill: accent },
        text("brand-name", input.brandName.toLocaleUpperCase(), width * 0.075, height * 0.59, width * 0.8, height * 0.035, Math.max(14, width * 0.017), accent, 750),
        text("headline", input.copy.headline, width * 0.075, height * 0.68, width * 0.82, height * 0.13, Math.max(34, width * 0.06), ink, 800),
        text("supporting-line", input.copy.supportingLine, width * 0.075, height * 0.83, width * 0.58, height * 0.09, Math.max(16, width * 0.021), ink, 450),
        text("call-to-action", input.copy.callToAction, width * 0.7, height * 0.86, width * 0.23, height * 0.05, Math.max(13, width * 0.016), accent, 800),
      ],
    };
  }
  if (layout === "grid") {
    return {
      id: `${input.id}-page-1`, name: "Grid campaign", role: "cover", width, height,
      background: { type: "color", color: paper },
      layers: [
        image("ai-artwork", width * 0.06, height * 0.06, width * 0.53, height * 0.51, "rounded-rectangle"),
        { id: "grid-copy-card", type: "shape", shape: "rounded-rectangle", x: width * 0.55, y: height * 0.16, width: width * 0.39, height: height * 0.58, fill: ink },
        text("brand-name", input.brandName.toLocaleUpperCase(), width * 0.61, height * 0.22, width * 0.28, height * 0.04, Math.max(13, width * 0.015), accent, 750),
        text("headline", input.copy.headline, width * 0.61, height * 0.32, width * 0.28, height * 0.22, Math.max(28, width * 0.045), "#FFFFFF", 800),
        text("supporting-line", input.copy.supportingLine, width * 0.61, height * 0.58, width * 0.28, height * 0.11, Math.max(14, width * 0.019), "#FFFFFF", 450),
        text("call-to-action", input.copy.callToAction, width * 0.075, height * 0.72, width * 0.82, height * 0.065, Math.max(18, width * 0.024), ink, 800),
      ],
    };
  }
  if (layout === "type-led") {
    return {
      id: `${input.id}-page-1`, name: "Type-led campaign", role: "cover", width, height,
      background: { type: "color", color: ink },
      layers: [
        image("ai-artwork", width * 0.58, height * 0.08, width * 0.34, height * 0.42, "rounded-rectangle"),
        text("brand-name", input.brandName.toLocaleUpperCase(), width * 0.075, height * 0.08, width * 0.45, height * 0.04, Math.max(15, width * 0.018), accent, 750),
        text("headline", input.copy.headline, width * 0.075, height * 0.2, width * 0.79, height * 0.31, Math.max(40, width * 0.082), "#FFFFFF", 850),
        text("supporting-line", input.copy.supportingLine, width * 0.075, height * 0.61, width * 0.8, height * 0.11, Math.max(17, width * 0.024), "#FFFFFF", 450),
        ...button(height * 0.82, accent),
      ],
    };
  }
  const headlineY = height * (compact ? 0.54 : 0.57);
  const panelY = height * (compact ? 0.48 : 0.52);
  const panelHeight = height - panelY;
  return {
    id: `${input.id}-page-1`, name: "Campaign artwork", role: "cover", width, height,
    background: { type: "color", color: input.colors[2] ?? "#111A2C" },
    layers: [
      imageLayer("ai-artwork", input.dataUrl, width, height),
      { id: "image-shade", type: "shape", shape: "rectangle", x: 0, y: 0, width, height, fill: "#07111F", opacity: 0.2 },
      textPanel("copy-panel", width * 0.045, panelY, width * 0.91, panelHeight * 0.89, "#07111F", 0.73),
      textLayer("brand-name", input.brandName.toLocaleUpperCase(), width * 0.075, height * 0.065, width * 0.82, height * 0.045, Math.max(22, width * 0.027), { letterSpacing: 3, weight: 700, fontFamily: input.fonts[1] }),
      textLayer("headline", input.copy.headline, width * 0.085, headlineY, width * 0.82, height * (compact ? 0.17 : 0.2), Math.max(46, width * 0.075), { weight: 800, fontFamily: input.fonts[0] }),
      textLayer("supporting-line", input.copy.supportingLine, width * 0.09, height * (compact ? 0.73 : 0.76), width * 0.78, height * 0.085, Math.max(24, width * 0.029), { weight: 500, fontFamily: input.fonts[1] }),
      textPanel("cta-panel", width * 0.085, height * 0.87, width * 0.56, height * 0.075, input.colors[1] ?? "#2A91FF", 0.96),
      textLayer("call-to-action", input.copy.callToAction, width * 0.115, height * 0.885, width * 0.5, height * 0.04, Math.max(20, width * 0.024), { weight: 800, fontFamily: input.fonts[1] }),
    ],
  };
}

function makeBrochurePages(input: { id: string; dataUrl: string; brandName: string; colors: string[]; fonts: string[]; copy: DesignCopy }): DesignPage[] {
  const width = 3300;
  const height = 2550;
  const panelWidth = width / 3;
  const front: DesignPage = {
    id: `${input.id}-outside`, name: "Outside panels", role: "cover", width, height,
    background: { type: "color", color: "#101A2A" },
    layers: [
      imageLayer("brochure-cover-art", input.dataUrl, width, height),
      { id: "brochure-shade", type: "shape", shape: "rectangle", x: 0, y: 0, width, height, fill: "#07111F", opacity: 0.28 },
      { id: "brochure-cover-panel", type: "shape", shape: "rectangle", x: panelWidth * 2, y: 0, width: panelWidth, height, fill: input.colors[0] ?? "#102642", opacity: 0.58 },
      ...[1, 2].map((index) => ({ id: `fold-${index}`, type: "shape" as const, shape: "rectangle" as const, x: panelWidth * index, y: height * 0.04, width: 3, height: height * 0.92, fill: "#FFFFFF", opacity: 0.55 })),
      textLayer("brochure-brand", input.brandName.toLocaleUpperCase(), panelWidth * 2.08, height * 0.13, panelWidth * 0.8, height * 0.05, 40, { weight: 750, letterSpacing: 3, fontFamily: input.fonts[1] }),
      textLayer("brochure-headline", input.copy.headline, panelWidth * 2.08, height * 0.4, panelWidth * 0.8, height * 0.24, 112, { weight: 800, fontFamily: input.fonts[0] }),
      textLayer("brochure-support", input.copy.supportingLine, panelWidth * 2.08, height * 0.67, panelWidth * 0.78, height * 0.1, 42, { weight: 500, fontFamily: input.fonts[1] }),
      textPanel("brochure-cta-panel", panelWidth * 2.08, height * 0.82, panelWidth * 0.78, height * 0.08, input.colors[1] ?? "#2A91FF", 0.96),
      textLayer("brochure-cta", input.copy.callToAction, panelWidth * 2.14, height * 0.84, panelWidth * 0.68, height * 0.04, 34, { weight: 800 }),
    ],
  };
  const inside: DesignPage = {
    id: `${input.id}-inside`, name: "Inside panels", role: "content", width, height,
    background: { type: "color", color: "#F7F5EF" },
    layers: [
      imageLayer("brochure-inside-art", input.dataUrl, width, height * 0.32),
      { id: "inside-image-shade", type: "shape", shape: "rectangle", x: 0, y: 0, width, height: height * 0.32, fill: "#07111F", opacity: 0.23 },
      textLayer("inside-brand", input.brandName.toLocaleUpperCase(), width * 0.055, height * 0.045, width * 0.86, height * 0.05, 42, { weight: 750, letterSpacing: 3 }),
      textLayer("inside-heading", "A closer look", width * 0.055, height * 0.16, width * 0.86, height * 0.1, 94, { weight: 800 }),
      ...input.copy.sections.slice(0, 6).map((section, index) => {
        const column = index % 3;
        const row = Math.floor(index / 3);
        const x = column * panelWidth + panelWidth * 0.08;
        const y = height * (0.4 + row * 0.27);
        return [
          textPanel(`inside-panel-${index}`, x, y, panelWidth * 0.84, height * 0.22, "#FFFFFF", 1),
          textLayer(`inside-heading-${index}`, section.title, x + 26, y + 28, panelWidth * 0.76, height * 0.07, 40, { color: input.colors[0] ?? "#102642", weight: 750, fontFamily: input.fonts[0] }),
          textLayer(`inside-copy-${index}`, section.body, x + 26, y + height * 0.09, panelWidth * 0.76, height * 0.1, 27, { color: "#344358", weight: 450, fontFamily: input.fonts[1] }),
        ] as DesignLayer[];
      }).flat(),
      textLayer("inside-contact", input.copy.callToAction, width * 0.07, height * 0.94, width * 0.86, height * 0.035, 31, { color: input.colors[0] ?? "#102642", weight: 800 }),
    ],
  };
  return [front, inside];
}

function makeCarouselPages(input: {
  id: string;
  dataUrl: string;
  carouselImageData: Buffer[];
  pageCount: number;
  brandName: string;
  colors: string[];
  fonts: string[];
  copy: DesignCopy;
  layout?: string;
}): DesignPage[] {
  const width = 1080;
  const height = 1080;
  const cover = makeFlyerPage({
    id: `${input.id}-cover`, size: { width, height }, dataUrl: input.dataUrl, brandName: input.brandName,
    colors: input.colors, fonts: input.fonts, copy: input.copy, format: "carousel", layout: input.layout,
  });
  const sections = input.copy.sections.slice(0, input.pageCount - 1);
  const slides = sections.map((section, index): DesignPage => {
    const dark = index % 2 === 0;
    const background = dark ? input.colors[0] ?? "#102642" : input.colors[2] ?? "#F4F0E8";
    const foreground = dark ? "#FFFFFF" : "#18283D";
    const accent = input.colors[1] ?? "#3298ED";
    const imageData = input.carouselImageData[index]!;
    const imageSrc = `data:image/webp;base64,${imageData.toString("base64")}`;
    const pageNumber = index + 2;
    const imagePositions = [
      { x: width * 0.64, y: 0, width: width * 0.36, height },
      { x: width * 0.08, y: height * 0.56, width: width * 0.84, height: height * 0.32 },
      { x: 0, y: height * 0.18, width: width * 0.43, height: height * 0.58 },
      { x: width * 0.53, y: height * 0.12, width: width * 0.39, height: height * 0.56 },
      { x: width * 0.08, y: height * 0.1, width: width * 0.84, height: height * 0.42 },
    ] as const;
    const composition = index % imagePositions.length;
    const placement = imagePositions[composition]!;
    const imageId = `slide-${pageNumber}-image`;
    const image = { ...imageLayer(imageId, imageSrc, placement.width, placement.height), x: placement.x, y: placement.y };
    const textX = composition === 2 ? width * 0.51 : width * 0.075;
    const textY = composition === 1 ? height * 0.1 : composition === 4 ? height * 0.58 : height * 0.25;
    const textWidth = composition === 2 ? width * 0.41 : composition === 4 ? width * 0.84 : width * 0.53;
    return {
      id: `${input.id}-slide-${pageNumber}`,
      name: `Slide ${pageNumber}`,
      role: index === sections.length - 1 ? "closing" : "content",
      width,
      height,
      background: { type: "color", color: background },
      layers: [
        image,
        { id: `slide-${pageNumber}-image-tint`, type: "shape", shape: "rectangle", ...placement, fill: accent, opacity: 0.08 },
        { id: `slide-${pageNumber}-accent`, type: "shape", shape: "rectangle", x: textX, y: textY - height * 0.06, width: width * 0.11, height: 8, fill: accent },
        { id: `slide-${pageNumber}-heading`, type: "text", x: textX, y: textY, width: textWidth, height: height * 0.22, text: section.title, fontFamily: input.fonts[0] || "Inter, sans-serif", fontSize: 62, fontWeight: 800, color: foreground, lineHeight: 1.08 },
        { id: `slide-${pageNumber}-body`, type: "text", x: textX, y: textY + height * 0.26, width: textWidth, height: height * (composition === 4 ? 0.11 : 0.2), text: section.body, fontFamily: input.fonts[1], fontSize: 28, fontWeight: 450, color: foreground, lineHeight: 1.35 },
        { id: `slide-${pageNumber}-number`, type: "text", x: width * 0.075, y: height * 0.92, width: width * 0.5, height: height * 0.035, text: `${String(pageNumber).padStart(2, "0")}  /  ${String(input.pageCount).padStart(2, "0")}`, fontFamily: input.fonts[1], fontSize: 20, fontWeight: 700, color: foreground },
      ],
    };
  });
  return [cover, ...slides];
}

export function createAiDesignDocument(input: {
  id: string;
  title: string;
  format: ImageDesignFormat;
  layout?: string;
  templateId?: string;
  brandName: string;
  colors: string[];
  fonts: string[];
  imageData: Buffer;
  carouselImageData?: Buffer[];
  carouselPageCount?: number;
  copy: DesignCopy;
  prompt: string;
  model: string;
  logoSrc?: string;
  provider?: string;
}): DesignDocument {
  const palette = input.colors.filter((color) => /^#[\da-f]{6}$/i.test(color)).slice(0, 6);
  const finalPalette = [
    palette[0] ?? "#24364B",
    palette[1] ?? palette[0] ?? "#9A8258",
    palette[2] ?? "#F4F0E8",
  ];
  const dataUrl = `data:image/webp;base64,${input.imageData.toString("base64")}`;
  const size = input.format === "brochure" ? { width: 3300, height: 2550 } : getDesignPageSize(input.format);
  const pageCount = Math.min(10, Math.max(2, input.carouselPageCount ?? 6));
  if (input.format === "carousel" && (input.carouselImageData?.length ?? 0) < pageCount - 1) {
    throw new Error("Every carousel slide needs its own generated image. Regenerate the carousel artwork.");
  }
  if (input.format === "carousel" && input.copy.sections.length < pageCount - 1) {
    throw new Error(`The carousel needs ${pageCount - 1} specific content sections after its cover.`);
  }
  const pages = input.format === "brochure"
    ? makeBrochurePages({ id: input.id, dataUrl, brandName: input.brandName, colors: finalPalette, fonts: input.fonts, copy: input.copy })
    : input.format === "carousel"
      ? makeCarouselPages({
          id: input.id,
          dataUrl,
          carouselImageData: input.carouselImageData!.slice(0, pageCount - 1),
          pageCount,
          brandName: input.brandName,
          colors: finalPalette,
          fonts: input.fonts,
          copy: input.copy,
          layout: input.layout,
        })
      : [makeFlyerPage({ id: input.id, size, dataUrl, brandName: input.brandName, colors: finalPalette, fonts: input.fonts, copy: input.copy, format: input.format, layout: input.layout })];
  const finalPages = input.logoSrc
    ? pages.map((page) => ({
        ...page,
        layers: [
          ...page.layers.filter((layer) => layer.type !== "text" || !/brand/i.test(layer.id)),
          {
            id: `brand-logo-${page.id}`,
            type: "image" as const,
            x: page.width * 0.06,
            y: page.height * 0.03,
            width: page.width * 0.2,
            height: page.height * 0.09,
            src: input.logoSrc,
            fit: "contain" as const,
          },
        ],
      }))
    : pages;
  return parseDesignDocument({
    version: designDocumentVersion,
    id: input.id,
    title: input.title,
    ...(input.templateId ? { templateId: input.templateId } : {}),
    palette: finalPalette,
    metadata: {
      layout: input.layout ?? "editorial",
      provider: input.provider ?? "cloudflare",
      model: input.model,
      prompt: input.prompt.slice(0, 2200),
      ...(input.fonts[0] ? { brandFont: input.fonts[0] } : {}),
      imageMimeType: "image/webp",
    },
    pages: finalPages,
  });
}
