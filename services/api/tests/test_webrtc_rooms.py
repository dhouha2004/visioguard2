import json

from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.api.webrtc_rooms import manager, router
from app.main import app as main_app


def build_client() -> TestClient:
    app = FastAPI()
    app.include_router(router)
    return TestClient(app)


def receive_json(websocket) -> dict:
    return json.loads(websocket.receive_text())


def setup_function():
    manager.reset()


def teardown_function():
    manager.reset()


def test_room_join_and_ready_flow():
    with build_client() as client:
        with client.websocket_connect("/webrtc/ws/test-room") as caller:
            caller_joined = receive_json(caller)
            assert caller_joined == {
                "type": "joined",
                "room_id": "test-room",
                "role": "caller",
                "participants": 1,
            }

            with client.websocket_connect("/webrtc/ws/test-room") as callee:
                callee_joined = receive_json(callee)
                assert callee_joined == {
                    "type": "joined",
                    "room_id": "test-room",
                    "role": "callee",
                    "participants": 2,
                }

                assert receive_json(caller) == {
                    "type": "ready",
                    "room_id": "test-room",
                    "participants": 2,
                }
                assert receive_json(callee) == {
                    "type": "ready",
                    "room_id": "test-room",
                    "participants": 2,
                }


def test_room_relays_signaling_messages_between_peers():
    with build_client() as client:
        with client.websocket_connect("/webrtc/ws/relay-room") as caller:
            receive_json(caller)

            with client.websocket_connect("/webrtc/ws/relay-room") as callee:
                receive_json(callee)
                receive_json(caller)
                receive_json(callee)

                offer = {"type": "offer", "sdp": "v=0"}
                answer = {"type": "answer", "sdp": "v=0"}
                candidate = {
                    "type": "ice-candidate",
                    "candidate": {
                        "candidate": "candidate:1 1 UDP 2122252543 192.0.2.1 3478 typ host",
                        "sdpMid": "0",
                        "sdpMLineIndex": 0,
                    },
                }

                caller.send_text(json.dumps(offer))
                assert receive_json(callee) == offer

                callee.send_text(json.dumps(answer))
                assert receive_json(caller) == answer

                caller.send_text(json.dumps(candidate))
                assert receive_json(callee) == candidate


def test_room_full_is_rejected():
    with build_client() as client:
        with client.websocket_connect("/webrtc/ws/full-room") as first:
            receive_json(first)

            with client.websocket_connect("/webrtc/ws/full-room") as second:
                receive_json(second)
                receive_json(first)
                receive_json(second)

                with client.websocket_connect("/webrtc/ws/full-room") as third:
                    error = receive_json(third)
                    assert error == {
                        "type": "error",
                        "message": "Room is full",
                    }

                assert manager.room_info() == {"full-room": 2}


def test_disconnect_notifies_remaining_peer():
    with build_client() as client:
        with client.websocket_connect("/webrtc/ws/disconnect-room") as caller:
            receive_json(caller)

            with client.websocket_connect("/webrtc/ws/disconnect-room") as callee:
                receive_json(callee)
                receive_json(caller)
                receive_json(callee)

            assert receive_json(caller) == {
                "type": "peer-disconnected",
                "room_id": "disconnect-room",
            }


def test_status_endpoints_report_active_rooms():
    with build_client() as client:
        status = client.get("/webrtc")
        assert status.status_code == 200
        assert status.json()["status"] == "WebRTC room signaling server is running"

        with client.websocket_connect("/webrtc/ws/list-room") as caller:
            receive_json(caller)

            rooms = client.get("/webrtc/rooms")
            assert rooms.status_code == 200
            assert rooms.json() == {"rooms": {"list-room": 1}}


def test_main_app_registers_the_room_signaling_routes():
    paths = {route.path for route in main_app.routes}
    assert "/webrtc" in paths
    assert "/webrtc/rooms" in paths
    assert "/webrtc/ws/{room_id}" in paths
