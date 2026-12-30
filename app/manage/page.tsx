'use client';

import ManageView from '@/components/ManageView';
import { Suspense } from 'react';

export default function ManagePage() {
    return (
        <Suspense fallback={<div className="min-h-screen px-4 safe-area-y">Loading...</div>}>
            <ManageView source="main" />
        </Suspense>
    );
}
