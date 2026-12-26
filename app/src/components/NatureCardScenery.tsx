export function NatureCardScenery() {
  return (
    <span className="nature-card-scenery" aria-hidden="true">
      <span className="nature-card-scenery__dawn" />
      <span className="nature-card-scenery__night nature-card-scenery__moon" />
      <span className="nature-card-scenery__night nature-card-scenery__star-one" />
      <span className="nature-card-scenery__night nature-card-scenery__star-two" />
      <span className="nature-card-scenery__night nature-card-scenery__star-three" />
      <svg
        className="nature-card-scenery__trees"
        viewBox="0 0 800 46"
        preserveAspectRatio="none"
        fill="currentColor"
        focusable="false"
      >
        <path d="M-10 46 8 18 26 46 44 30 62 46 80 10 98 46 116 26 134 46 152 14 170 46 188 30 206 46 224 8 242 46 260 24 278 46 296 14 314 46 332 28 350 46 368 10 386 46 404 24 422 46 440 14 458 46 476 30 494 46 512 8 530 46 548 26 566 46 584 12 602 46 620 28 638 46 656 10 674 46 692 24 710 46 728 14 746 46 764 30 782 46 800 12 818 46Z" />
      </svg>
      <span className="nature-card-scenery__night nature-card-scenery__firefly" />
    </span>
  );
}
