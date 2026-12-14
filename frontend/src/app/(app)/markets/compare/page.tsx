import type { Metadata } from "next";
import { Suspense } from "react";

import { LoadingRows } from "@/components/common/states";
import { CompareView } from "@/features/markets/compare-view";

export const metadata: Metadata = { title: "Compare assets" };

export default function CompareAssetsPage() {
  return (
    <Suspense fallback={<LoadingRows rows={8} />}>
      <CompareView />
    </Suspense>
  );
}
