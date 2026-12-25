// test/qr-picture.ts — a QR code as a PNG, drawn by the component the dashboard shows (qrcode.react).
import { QRCodeSVG } from "qrcode.react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import sharp from "sharp";

export async function qrPng(text: string, size = 420): Promise<Uint8Array> {
  const svg = renderToStaticMarkup(createElement(QRCodeSVG, { value: text, size, marginSize: 4, xmlns: "http://www.w3.org/2000/svg" }));
  return new Uint8Array(await sharp(Buffer.from(svg)).png().toBuffer());
}
