'use client';
import { useRouter } from 'next/navigation';
import { useEffect } from 'react';
import { homeFor, useMe } from '@/components/shell';
/** Sends each person to the first page of their own menu. */
export default function Start() {
  const me = useMe(), router = useRouter();
  useEffect(() => router.replace(homeFor(me.role)), [me.role, router]);
  return null;
}
