// These keys and dimensions match the stock label editor. The stock page
// owns article quantities, layout and calibration. Never repeat the batch.
export const LABEL_FORMATS = {
  "r-40x30": { width: 40, height: 30, title: "Rouleau 40 × 30 mm" },
  "r-50x30": { width: 50, height: 30, title: "Rouleau 50 × 30 mm" },
  "r-57x32": { width: 57, height: 32, title: "Rouleau 57 × 32 mm" },
  "r-70x32": { width: 70, height: 32, title: "Rouleau 70 × 32 mm" },
  "a4-24": { width: 70, height: 37.1, sheet: true, title: "Planche A4 · 24 étiquettes" },
  "a4-65": { width: 38.1, height: 21.2, sheet: true, left: 4.7, top: 10.7, title: "Planche A4 · 65 étiquettes" },
};
export const DEFAULT_LABEL_FORMAT = "r-50x30";
export const validFormat = key => typeof key === "string" && Object.hasOwn(LABEL_FORMATS, key);

export function cleanLabels(raw) {
  return {
    printer: typeof raw?.printer === "string" && raw.printer.length <= 200 ? raw.printer : "",
    format: validFormat(raw?.format) ? raw.format : "",
    confirm: raw?.confirm !== false,
    mono: raw?.mono !== false,
    driverPaper: raw?.driverPaper === true,
  };
}

export function changeLabelSetting(labels, key, value, printers) {
  if (key === "printer") {
    if (typeof value !== "string" || value.length > 200 || (value && !printers.some(p => p.name === value)))
      throw new Error("Unknown label printer");
    // Selecting a different queue never carries silent printing across.
    return { ...labels, printer: value, confirm: true };
  }
  if (key === "format" ? value !== "" && !validFormat(value)
      : !["confirm", "mono", "driverPaper"].includes(key) || typeof value !== "boolean")
    throw new Error("Invalid label setting");
  return { ...labels, [key]: value };
}

export function labelOptions(labels, format, printers) {
  if (!validFormat(format)) throw new Error("Unknown label format");
  const f = LABEL_FORMATS[format];
  const found = labels.printer && printers.some(p => p.name === labels.printer);
  const options = { silent: false, copies: 1, printBackground: true, color: !labels.mono, margins: { marginType: "none" } };
  if (found) {
    options.deviceName = labels.printer;
    options.silent = !labels.confirm;
  }
  if (found && labels.driverPaper) options.usePrinterDefaultPageSize = true;
  else options.pageSize = f.sheet ? "A4" : { width: f.width * 1000, height: f.height * 1000 };
  return options;
}

export function labelPdfOptions(format) {
  if (!validFormat(format)) throw new Error("Unknown label format");
  const f = LABEL_FORMATS[format];
  return { pageSize: f.sheet ? "A4" : { width: f.width / 25.4, height: f.height / 25.4 },
    printBackground: true, margins: { top: 0, bottom: 0, left: 0, right: 0 } };
}
