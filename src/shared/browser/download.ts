export function download(name: string, content: unknown) {
  const url = URL.createObjectURL(new Blob([typeof content === "string" ? content : JSON.stringify(content)], { type: "application/json" }));
  const a = document.createElement("a"); a.href = url; a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url),60_000);
}
