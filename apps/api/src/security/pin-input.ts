export function parsePipedPin(input: string): { pin: string; confirmation: string } {
  const [pin = "", confirmation = ""] = input.split(/\r?\n/, 2);
  if (!pin || !confirmation) throw new Error("Expected the PIN and confirmation as two lines on stdin");
  return { pin, confirmation };
}
