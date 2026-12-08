import { describe, expect, it } from "vite-plus/test";
import { DATA_FIELD, photoFormData } from "./photoForm";

describe("photoFormData", () => {
  it("sends the fields as JSON and the photos in order: files for new, keys for kept", () => {
    const key = "lost_found/6f1c2d3e-0000-4000-8000-000000000000/" + "a".repeat(32) + ".webp";
    const blob = new Blob([new Uint8Array([1, 2])], { type: "image/webp" });
    const form = photoFormData({ title: "Keys" }, [
      { id: "1", src: "x", key },
      { id: "2", src: "y", blob },
    ]);
    expect(JSON.parse(form.get(DATA_FIELD) as string)).toEqual({ title: "Keys" });
    const sent = form.getAll("photos");
    expect(sent[0]).toBe(key);
    expect(sent[1]).toBeInstanceOf(File);
    expect((sent[1] as File).type).toBe("image/webp");
  });
});
