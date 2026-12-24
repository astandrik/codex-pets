import Image from "next/image";
import { ArrowUpRight } from "@gravity-ui/icons";
import { Text } from "@/components/GravityUI/GravityUI";
import { withBasePath } from "@/lib/base-path";
import "./CommunityProjects.scss";

const communityProjects = [
  {
    id: "tokeni",
    label: "Tokeni Bar",
    logo: "tokeni-bar.png",
    ariaLabel: "Tokeni Bar — import pet ZIPs on macOS",
    href: "https://github.com/beez-team/tokeni-bar/blob/main/docs/COMPANION_PACKS.md#import-and-apply-an-appearance",
  },
  {
    id: "music",
    label: (
      <>
        CanvasTTY <span className="community-projects__suffix">Music</span>
      </>
    ),
    logo: "red-panda.webp",
    ariaLabel: "CanvasTTY Music — music player featuring Red Panda",
    href: "https://github.com/Alitryel/canvastty-music",
  },
  {
    id: "laazienda",
    label: "LaAzienda",
    logo: "laazienda.svg",
    ariaLabel: "LaAzienda — characters for AI agents",
    href: "https://github.com/VincentL01/LaAzienda#character-packs",
  },
];

type CommunityProjectsProps = {
  placement: "home" | "about";
};

export function CommunityProjects({ placement }: CommunityProjectsProps) {
  return (
    <article
      className={`community-projects community-projects--${placement}`}
      aria-labelledby="community-projects"
    >
      <div className="community-projects__panel">
        <Text variant="caption-2" as="h2" id="community-projects">
          Community projects
        </Text>
        <ul className="community-projects__list">
          {communityProjects.map(({ id, href, logo, label, ariaLabel }) => (
            <li key={id}>
              <a
                className={`community-projects__link community-projects__link--${id}`}
                href={href}
                aria-label={ariaLabel}
                target="_blank"
                rel="noopener noreferrer"
              >
                <Image
                  src={withBasePath(`/assets/community/${logo}`)}
                  alt=""
                  width={52}
                  height={52}
                  unoptimized
                />
                <span>{label}</span>
                <ArrowUpRight
                  className="community-projects__arrow"
                  width={16}
                  height={16}
                  aria-hidden="true"
                />
              </a>
            </li>
          ))}
        </ul>
      </div>
    </article>
  );
}
