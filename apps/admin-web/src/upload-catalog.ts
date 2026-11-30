import { createCatalogReader } from "./catalog.js";
import { english } from "./upload-english.js";

export const { read: uploadCatalog, validate: validateUploadCatalogs } =
  createCatalogReader("upload", english);
