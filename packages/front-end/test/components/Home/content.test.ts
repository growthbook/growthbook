import { nextSlide } from "@/components/Home/content";

// Every slide autoplay shows, starting on `start`, until it stops.
function autoplay(start: number, count: number): number[] {
  const shown = [start];
  for (let i = nextSlide(start, count, start); i !== null; ) {
    shown.push(i);
    i = nextSlide(i, count, start);
  }
  return shown;
}

describe("nextSlide", () => {
  it("shows each slide once from the first and stops on the last", () => {
    expect(autoplay(0, 5)).toEqual([0, 1, 2, 3, 4]);
  });

  it("wraps when started mid-way and stops on the slide before the start", () => {
    expect(autoplay(3, 5)).toEqual([3, 4, 0, 1, 2]);
  });

  it("never advances a single slide", () => {
    expect(nextSlide(0, 1, 0)).toBeNull();
  });
});
