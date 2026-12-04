'use client';
import { useParams } from 'next/navigation';
import { Room } from '@/components/room';
export default function RoomPage() { return <Room id={useParams<{ id: string }>().id} side="candidate" />; }
