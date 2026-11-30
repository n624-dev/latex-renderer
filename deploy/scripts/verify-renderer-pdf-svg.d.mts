type CaptureEvidence = {
  text: string;
  manifest: unknown;
  svg: string;
  convertedSvg: string;
};

type Observation = {
  page: string;
  pageref: string;
  jobname: string;
  date: string;
  sample: string;
};

export function verifyRendererPdfSvg(
  pdfText: string,
  captures: Record<"same" | "date" | "seed", CaptureEvidence>,
): { pdf: Observation; svg: Record<"same" | "date" | "seed", Observation> };
