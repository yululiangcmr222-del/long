export const windowSize = 16_384;

// Compute only the two boundaries needed by the visible window, not a list of all chunks.
export function windowText(text:string, page:number) {
  function boundary(index:number) {
    const offset = index * windowSize;
    const before = text.charCodeAt(offset-1);
    const after = text.charCodeAt(offset);
    return before >= 0xd800 && before <= 0xdbff && after >= 0xdc00 && after <= 0xdfff ? offset-1 : offset;
  }
  return text.slice(boundary(page),boundary(page+1));
}
