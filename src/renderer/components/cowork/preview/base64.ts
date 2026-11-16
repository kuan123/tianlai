// 预览器共用：base64（workspace:readFileBase64 通道产物）→ 字节数组。
// Docx/Pptx 交给库解析、Excel 的 CSV 编码嗅探都要走这一步，抽公共替代各自复制。
export const base64ToUint8 = (base64: string): Uint8Array => {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
};
