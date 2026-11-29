import TopTrustBar from "@/Components/Pages/GetFreeMovingQuotePage/TopTrustBar";
import ResponsiveNavbar from "./ResponsiveNavbar/ResponsiveNavbar";
export default function Header({ localSections = false, showGallery = true }) {
  return (
    <>
      <TopTrustBar />
      <ResponsiveNavbar localSections={localSections} showGallery={showGallery} />
      <div className="header-offset" aria-hidden="true" />
    </>
  );
}
